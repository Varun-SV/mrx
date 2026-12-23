"""Check the transfer boundary without a network, model weights or a GPU."""

import json
from pathlib import Path
import re
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call

import torch

from . import benchmark
from .neural import (
    LAYER,
    STATIONS,
    Packet,
    Receiver,
    Source,
    profile,
    training_examples,
    unpack,
)
from .server import FILES, Lab


class PacketTests(unittest.TestCase):
    def test_frozen_packet_is_only_the_six_taps(self):
        decoder = Mock()
        source = Source(decoder)
        sentences = benchmark.describe(next(benchmark.make_maps()), 0)
        hidden = torch.arange(6 * 768, dtype=torch.bfloat16).view(6, 768)
        decoder.read.return_value = {LAYER: hidden}
        packet = source.capture(sentences)
        decoder.read.assert_called_once_with(sentences, (LAYER,))
        self.assertEqual(len(packet.data), 9216)
        saved = hidden.clone()
        hidden.zero_()
        recovered = unpack([packet], 768)[0]
        torch.testing.assert_close(recovered, saved)
        self.assertEqual(torch.tensor(profile(recovered)).shape, (6, 64))
        with self.assertRaises(ValueError):
            unpack([Packet(packet.data[:-1])], 768)
        for bad in (sentences[:5], sentences[:-1] + ["incomplete"], [None] * 6):
            with self.assertRaises(ValueError):
                source.capture(bad)
        decoder.read.assert_called_once()

    def test_calibration_excludes_reserved_edges_and_questions(self):
        samples = list(training_examples())
        self.assertEqual(len(samples), 192)
        for sentence, origin, target in samples:
            self.assertTrue(sentence.endswith("."))
            self.assertNotIn("?", sentence)
            self.assertNotIn(target, (origin, (origin + 1) % 6))


class ReaderTests(unittest.TestCase):
    def setUp(self):
        self.b = Mock(device="cpu", dtype=torch.float32)
        self.b.embeddings.return_value = torch.zeros(1, 1, 64)
        self.b.embed = torch.nn.Embedding(10, 64)
        self.b.tokens.return_value = SimpleNamespace(
            input_ids=torch.tensor([[0]]), attention_mask=torch.ones(1, 1)
        )
        self.b.tokenizer.batch_decode.side_effect = lambda ids, **kw: [
            " " + (STATIONS + "XYZ!")[i.item()] for i in ids
        ]
        self.projection = Mock(center=torch.zeros(768))
        self.reader = Receiver(self.b, self.projection)
        self.memory = torch.randn(1, 2, 64)

    @staticmethod
    def predicts(token):
        logits = torch.zeros(1, 1, 10)
        logits[0, 0, token] = 1
        return SimpleNamespace(logits=logits, past_key_values=object())

    def test_open_keeps_both_continuous_vectors_per_statement(self):
        origins, targets = torch.randn(2, 6, 64)
        self.projection.return_value = SimpleNamespace(carry=origins, message=targets)
        inputs = self.reader.open([Packet(bytes(9216))])
        self.assertEqual(inputs.shape, (1, 25, 64))
        torch.testing.assert_close(inputs[0, 2::4], origins)
        torch.testing.assert_close(inputs[0, 4::4], targets)
        self.b.tokens.assert_not_called()
        self.b.tokenizer.batch_decode.assert_not_called()

    def test_each_hop_uses_b_previous_prediction_and_can_fail(self):
        self.b.model.side_effect = [self.predicts(i) for i in (5, 9, 2)]
        outputs = list(self.reader.follow(self.memory, ["A"], 3))
        self.assertEqual([s for s, _ in outputs], [["F"], [""], [""]])
        self.b.tokens.assert_called_once_with([" A"])
        for i, token in enumerate((0, 5, 9)):
            inputs = self.b.model.call_args_list[i].kwargs["inputs_embeds"]
            torch.testing.assert_close(inputs[0, -2], self.b.embed.weight[token])
            torch.testing.assert_close(inputs[:, :2], self.memory)
        for station, count in [("AB", 1), ("A", True), ("A", 0), ("C", 6)]:
            with self.assertRaises(ValueError):
                list(self.reader.follow(self.memory, [station], count))

    def test_literal_question_goes_to_b_with_the_saved_prefix(self):
        self.b.model.return_value = self.predicts(1)
        reply = next(self.reader.ask(self.memory, ["Which station comes after A?"]))
        self.assertEqual(reply, [" B"])
        self.b.tokens.assert_called_once_with(
            ["\n\nQuestion: Which station comes after A?\nAnswer:"]
        )
        inputs = self.b.model.call_args.kwargs["inputs_embeds"]
        torch.testing.assert_close(inputs[:, :2], self.memory)
        for question in ["", "x" * 201, "two\nlines", 12]:
            with self.assertRaises(ValueError):
                next(self.reader.ask(self.memory, [question]))

    def test_generation_uses_b_tokens_even_if_an_arrow_is_missing(self):
        tokens = [4, 2, 3, 5, 0]
        generated = [self.predicts(i) for i in tokens]
        self.b.model.side_effect = generated
        line = benchmark.completions(self.reader, self.memory, ["D"])[0]
        self.assertEqual(line, " E C D F A")
        self.assertEqual(benchmark.parse_completion(line), "???")
        self.assertEqual(benchmark.parse_completion(" E -> B -> F"), "EBF")
        self.assertEqual(benchmark.parse_completion(" E -> B"), "EB?")
        self.b.tokens.assert_called_once()
        for i in range(1, len(tokens)):
            kwargs = self.b.model.call_args_list[i].kwargs
            self.assertIs(kwargs["past_key_values"], generated[i - 1].past_key_values)
            inputs = kwargs["inputs_embeds"]
            self.assertEqual(inputs.shape, (1, 1, 64))
            torch.testing.assert_close(inputs[0, 0], self.b.embed.weight[tokens[i - 1]])


class LabTests(unittest.TestCase):
    def setUp(self):
        self.lab = Lab()
        self.lab.status = {"state": "ready"}
        self.lab.source = Mock()
        self.packet = Packet(bytes(9216))
        self.lab.source.capture.return_value = self.packet
        self.lab.reader = Mock(width=768)
        self.memory = torch.randn(1, 8, 64)
        self.lab.reader.open.return_value = self.memory
        self.facts = benchmark.describe(next(benchmark.make_maps()), 0)

    def send(self, path, **body):
        events = []
        self.lab.process(path, body, lambda event, **kw: events.append((event, kw)))
        return events

    def test_one_capture_serves_multiple_questions_without_map_access(self):
        events = self.send("/transfer", facts=self.facts)
        self.assertEqual(
            [name for name, _ in events], ["encoding", "encoded", "sealed"]
        )
        key = events[-1][1]["key"]
        self.assertIs(self.lab.sessions[key], self.memory)
        self.lab.reader.follow.return_value = [(["F"], None), (["E"], None)]
        self.lab.reader.ask.return_value = [[" B"]]
        for station in "AC":
            reply = self.send("/ask", key=key, start=station, hops=2)
            self.assertEqual(
                [name for name, _ in reply], ["reading", "hop", "hop", "answered"]
            )
            self.assertEqual(reply[1][1]["station"], "F")
        self.lab.reader.follow.assert_has_calls(
            [call(self.memory, [s], 2, telemetry=True) for s in "AC"]
        )
        self.send("/ask", key=key, question="Where next?")
        self.lab.reader.ask.assert_called_once_with(self.memory, ["Where next?"])
        self.lab.reader.generate_path.return_value = [[" F"], [" ->"], [" C"]]
        generated = self.send("/ask", key=key, mode="generate", start="E", hops=2)
        self.assertEqual(
            [d["text"] for name, d in generated if name == "token"], [" F", " ->", " C"]
        )
        self.lab.reader.generate_path.assert_called_once_with(self.memory, ["E"], 2)
        self.lab.source.capture.assert_called_once_with(self.facts)
        self.lab.reader.open.assert_called_once_with([self.packet])

    def test_reject_mixed_payloads_and_expired_keys(self):
        with self.assertRaises(ValueError):
            self.send("/transfer", facts=self.facts, question="Where next?")
        self.lab.source.capture.assert_not_called()
        key = self.send("/transfer", facts=self.facts)[-1][1]["key"]
        with self.assertRaises(ValueError):
            self.send("/ask", key=key, start="A", hops=3, facts=self.facts)
        with self.assertRaises(ValueError):
            self.send("/ask", key=key, start="A", hops=3, mode="unknown")
        for _ in range(32):
            self.send("/transfer", facts=self.facts)
        with self.assertRaisesRegex(ValueError, "expired"):
            self.send("/ask", key=key, question="Where next?")
        self.assertEqual(len(self.lab.sessions), 32)
        self.lab.reader.ask.assert_not_called()
        self.lab.reader.follow.assert_not_called()

    def test_dashboard_ids_are_unique_and_assets_exist(self):
        for asset in FILES.values():
            self.assertTrue(asset.is_file(), asset)
        html = FILES["/"].read_text(encoding="utf-8")
        ids = re.findall(r'\bid="([^"]+)"', html)
        self.assertEqual(len(ids), len(set(ids)))
        js = FILES["/lab.js"].read_text(encoding="utf-8")
        self.assertFalse(set(re.findall(r"\$\('([^']+)'\)", js)) - set(ids))


class BenchmarkTests(unittest.TestCase):
    def test_saved_scores_and_swaps_match_the_underlying_maps(self):
        data = json.loads(
            Path(__file__).with_name("results.json").read_text(encoding="utf-8")
        )
        records = data["records"]
        maps = list(benchmark.make_maps())
        self.assertEqual(data["seed"], benchmark.SEED)
        self.assertEqual(len(maps), data["maps"])
        self.assertEqual(data["graphs"], maps)
        self.assertEqual(len(records), data["queries"])
        self.assertEqual(len(records), len(maps) * 2)
        for i, graph in enumerate(maps):
            pair = records[2 * i : 2 * i + 2]
            self.assertNotEqual(pair[0]["start"], pair[1]["start"])
            donor = maps[i - 1 if i % 8 else i + 7]
            for row in pair:
                self.assertEqual(row["map"], i)
                self.assertEqual(
                    row["target"], benchmark.reference(graph, row["start"])
                )
                self.assertEqual(row["donor"], benchmark.reference(donor, row["start"]))
                for mode, raw in row["completions"].items():
                    self.assertEqual(row[mode], benchmark.parse_completion(raw))
        self.assertEqual(
            data["generate_donor_matches"],
            sum(r["donor"] == r["generate_swapped"] for r in records),
        )
        self.assertEqual(
            data["donor_matches"], sum(r["donor"] == r["swapped"] for r in records)
        )
        for name, scores in data["scores"].items():
            self.assertEqual(benchmark.score(records, name), scores)
