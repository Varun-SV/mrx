"""No network, pretrained weights or CUDA required."""

from collections import Counter
from contextlib import redirect_stderr, redirect_stdout
import csv
from io import StringIO
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import torch

from .__main__ import live
from .benchmark import cases, parse, prepare, summarize
from .bridge import Decoder, Experiment, Projection, State, Writer, tune_writer
from .prompts import EXAMPLES, PREFIX, calibration, question, steps


class BridgeTests(unittest.TestCase):
    def test_writer_adapts_only_the_external_vectors(self):
        # Tiny differentiable decoder. The tuned table must change without
        # modifying the original token embeddings or a single model parameter.
        b = Mock(dtype=torch.float32)
        table = torch.nn.Embedding(10, 10).requires_grad_(False)
        original = table.weight.clone()
        b.digits.return_value = original
        b.embed = table
        b.embeddings.return_value = torch.zeros(1, 1, 10)
        targets = torch.arange(10)[:, None]
        b.tokens.return_value = SimpleNamespace(
            input_ids=targets, attention_mask=torch.ones_like(targets)
        )
        b.model.side_effect = lambda **kw: SimpleNamespace(
            logits=kw["inputs_embeds"][:, 1:2]
        )
        adapted = tune_writer(b)
        self.assertFalse(torch.equal(adapted, original))
        self.assertFalse(adapted.requires_grad)
        torch.testing.assert_close(table.weight, original)

    def test_unequal_widths_continuous_and_centered(self):
        x = torch.tensor([[0, 0], [1, 0], [0, 1], [1, 1]], dtype=torch.float)
        y = torch.cat((x, x.sum(1, keepdim=True)), 1)
        transform = Projection.fit(x, State(x, y), ridge=0.0001)
        z = transform(torch.tensor([[0.5, 0.25]]))
        self.assertEqual(z.carry.shape, (1, 2))
        self.assertEqual(z.message.shape, (1, 3))
        torch.testing.assert_close(
            z.message, torch.tensor([[0.5, 0.25, 0.75]]), atol=0.001, rtol=0
        )
        with self.assertRaises(ValueError):
            Projection.fit(x * 0, State(x, y))

    def test_reads_last_real_token_without_calling_a_head(self):
        model = Mock()
        model.eval.return_value.requires_grad_.return_value = model
        model.get_input_embeddings.return_value = torch.nn.Embedding(8, 3)
        model.base_model.return_value.hidden_states = (
            torch.arange(6).reshape(2, 3, 1),
        )
        decoder = Decoder(model, Mock())
        decoder.tokens = Mock(
            return_value=SimpleNamespace(
                input_ids=torch.tensor([[1, 2, 0], [2, 3, 4]]),
                attention_mask=torch.tensor([[1, 1, 0], [1, 1, 1]]),
            )
        )
        self.assertEqual(decoder.read(["a", "b"], (-1,))[-1].tolist(), [[1], [5]])
        model.assert_not_called()
        model.get_output_embeddings.assert_not_called()

    def test_only_continuous_carry_reaches_next_step(self):
        exp = Experiment.__new__(Experiment)
        exp.a, exp.layer = Mock(), -2
        exp.a.read.return_value = {-2: torch.zeros(1, 2)}
        first = State(torch.randn(1, 2), torch.randn(1, 3))
        final = State(torch.randn(1, 2), torch.randn(1, 3))
        exp.maps = {-2: Mock(side_effect=[first, final])}
        self.assertIs(exp.run("3+4-2"), final)
        calls = exp.a.read.call_args_list
        self.assertEqual(calls[0].args, ([PREFIX + "3+4="], (-2,), None))
        self.assertEqual(calls[1].args[0], ["-2="])
        self.assertIs(calls[1].args[2], first.carry)
        self.assertEqual(prepare(["3+4-2"]), [calls[0].args[0], calls[1].args[0]])

    def test_writer_injects_vector_and_returns_raw_model_output(self):
        b = Mock(dtype=torch.float32)
        b.embeddings.return_value = torch.zeros(1, 1, 3)
        b.embed.return_value = torch.zeros(1, 1, 3)
        b.tokenizer.decode.side_effect = ["unexpected", "\nignored"]
        b.model.return_value = SimpleNamespace(
            logits=torch.ones(1, 1, 2), past_key_values=()
        )
        message = torch.tensor([[3.0, 4.0, 5.0]])
        stream = []
        result = Writer(b).generate(message, "json", stream.append)
        inputs = b.model.call_args_list[0].kwargs["inputs_embeds"]
        torch.testing.assert_close(inputs[:, 1], message)
        self.assertEqual(result, ["unexpected"])
        self.assertEqual("".join(stream), "unexpected")
        self.assertIsNone(parse(result[0], "json"))

    def test_live_reuses_state_across_formats_and_resets(self):
        exp = Mock()
        state = State(torch.zeros(1, 2), torch.ones(1, 3))
        exp.run.return_value = state
        lines = StringIO("3+4\n:xml\n-2\n:reset\n2+3\n:quit\n")
        with (
            patch.object(sys, "stdin", lines),
            redirect_stdout(StringIO()),
            redirect_stderr(StringIO()),
        ):
            live(exp, "json")
        self.assertEqual(exp.run.call_count, 3)
        self.assertIs(exp.run.call_args_list[1].args[1], state)
        self.assertIsNone(exp.run.call_args_list[2].args[1])
        calls = exp.writer.generate.call_args_list
        self.assertIs(calls[0].args[0], calls[1].args[0])
        self.assertEqual([c.args[1] for c in calls], ["json", "xml", "xml", "xml"])


class ProtocolTests(unittest.TestCase):
    def test_saved_predictions_reproduce_scores_and_follow_donor(self):
        results = Path(__file__).parent / "results"
        with (results / "predictions.csv").open(encoding="utf-8", newline="") as f:
            rows = list(csv.DictReader(f))
        datasets = dict(cases(extended=True))
        for task, examples in datasets.items():
            sample = [r for r in rows if r["task"] == task]
            self.assertEqual([(r["input"], int(r["gold"])) for r in sample], examples)
        for prefix, run in (
            ("gpt2", "llama-gpt2"),
            ("distil_tuned", "llama-distilgpt2-tuned"),
        ):
            report = json.loads((results / f"{run}.json").read_text(encoding="utf-8"))
            for task, summary in report["scores"].items():
                sample = [r for r in rows if r["task"] == task]
                for suffix, method in (
                    ("", "latent"),
                    ("_swapped", "swapped"),
                    ("_text", "text"),
                ):
                    total = 0
                    for r in sample:
                        values = [
                            parse(r[f"{prefix}{suffix}_{s}"], s)
                            for s in ("json", "xml")
                        ]
                        total += values[0] == values[1] == int(r["gold"])
                    self.assertEqual(total, summary["methods"][method]["both_correct"])
                for r in sample:
                    donor = rows[int(r["donor_row"]) - 1]
                    self.assertNotEqual(r["input"], donor["input"])
                    for style in ("json", "xml"):
                        self.assertEqual(
                            r[f"{prefix}_swapped_{style}"], donor[f"{prefix}_{style}"]
                        )

    def test_prompts_and_input_bounds(self):
        self.assertEqual(steps("1 + 2 - 3"), ["1+2", "-3"])
        self.assertEqual(steps("-2", continuing=True), ["-2"])
        self.assertEqual(steps("How many?"), [question("How many?")])
        for invalid in ["", "-2", "3*4", "10+3", "3+4\n-2", "1" + "+2" * 33]:
            with self.assertRaises(ValueError):
                steps(invalid)

    def test_held_out_operations_and_balance(self):
        extended = list(cases(extended=True))
        self.assertEqual(list(cases()), extended[:3])
        self.assertEqual(extended[-1][0], "4_operations")
        self.assertEqual(len(calibration()), 108)
        for task, group in extended:
            self.assertEqual(len(set(q for q, _ in group)), len(group))
            self.assertEqual(
                Counter(d for _, d in group), {i: len(group) // 10 for i in range(10)}
            )
            if task == "questions":
                continue
            for expr, gold in group:
                current = int(expr[0])
                for i in range(1, len(expr), 2):
                    op = expr[i : i + 2]
                    self.assertGreaterEqual(int(op[-1]), 3)
                    self.assertNotIn(str(current) + op, EXAMPLES)
                    current += int(op)
                    self.assertIn(current, range(10))
                self.assertEqual(current, gold)

    def test_malformed_and_disagreeing_outputs_are_failures(self):
        rows = [
            {
                "gold": 5,
                "donor_gold": 2,
                "raw": {},
                "outputs": {"latent": {"json": '{"answer": 5}', "xml": xml}},
            }
            for xml in ["<answer>5</answer>", "<answer>4</answer>", "5"]
        ]
        self.assertEqual(
            summarize(rows)["methods"]["latent"],
            {
                "both_correct": 1,
                "both_valid": 2,
                "json_correct": 3,
                "xml_correct": 1,
                "disagreements": 1,
            },
        )
