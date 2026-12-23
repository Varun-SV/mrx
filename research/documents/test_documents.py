"""Offline tests for the document lab. No checkpoints or GPU required."""

from io import BytesIO
import json
from pathlib import Path
import re
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

import torch

from . import benchmark
from .extract import extract, FORMATS
from .neural import (
    Reader,
    Section,
    Source,
    attention_profile,
    check_question,
    literal,
    spans,
    suffix,
    value_profile,
)
from .server import Handler, Lab


def archive(files):
    data = BytesIO()
    with ZipFile(data, "w") as f:
        for name, text in files.items():
            f.writestr(name, text)
    return data.getvalue()


class ExtractionTests(unittest.TestCase):
    def test_plain_and_html(self):
        text = "Málaga\n東京"
        for encoding in ("utf-8-sig", "utf-16"):
            self.assertEqual(extract("md", text.encode(encoding)), text)
        html = b"<head><title>Title</title></head><script>fake</script><p>A &amp; B</p>"
        self.assertEqual(extract("html", html), "A & B")

    def test_office_text_and_slide_order(self):
        word = '<doc xmlns:w="word"><w:p><w:t>New </w:t><w:t>York</w:t></w:p><w:p>10</w:p></doc>'
        self.assertEqual(
            extract("docx", archive({"word/document.xml": word})), "New York\n10"
        )
        self.assertEqual(
            extract(
                "odt", archive({"content.xml": "<doc><h>Day</h><p>Sunday</p></doc>"})
            ),
            "Day\nSunday",
        )
        slides = {
            "ppt/slides/slide10.xml": "<p>Last</p>",
            "ppt/slides/slide2.xml": "<p>First</p>",
        }
        self.assertEqual(
            extract("pptx", archive(slides)), "[Slide 1]\nFirst\n[Slide 2]\nLast"
        )

    def test_sheet_does_not_execute_formulas(self):
        from openpyxl import Workbook

        book = Workbook()
        book.active.append(["Port", "Cases", "Total"])
        book.active.append(["Cove", 5, "=2*B2"])
        data = BytesIO()
        book.save(data)
        self.assertEqual(
            extract("xlsx", data.getvalue()), "Sheet\nPort\tCases\tTotal\nCove\t5"
        )

    def test_rejects_invalid_input_and_oversize(self):
        for ext, body in (
            ("exe", b"x"),
            ("txt", b""),
            ("md", b"a\x00b"),
            ("txt", b"   "),
            ("docx", b"broken"),
            ("txt", b"x" * 500001),
        ):
            with self.subTest(ext=ext), self.assertRaises(ValueError):
                extract(ext, body)
        with (
            patch("research.documents.extract.MAX_FILE", 1),
            self.assertRaises(ValueError),
        ):
            extract("txt", b"12")

    def test_image_reports_ocr(self):
        from PIL import Image

        buffer = BytesIO()
        Image.new("RGB", (100, 50)).save(buffer, "PNG")
        emit = Mock()
        with patch("research.documents.extract.ocr", return_value="Text"):
            self.assertEqual(extract("png", buffer.getvalue(), emit), "Text")
        emit.assert_called_once_with("page", number=1, total=1, ocr=True)


def cache(n, layers=1):
    return SimpleNamespace(
        layers=[
            SimpleNamespace(
                keys=torch.zeros(1, 2, n, 128), values=torch.ones(1, 2, n, 128)
            )
            for _ in range(layers)
        ]
    )


class TransferTests(unittest.TestCase):
    def test_snapshot_has_no_text_and_forks_have_independent_storage(self):
        src = cache(10)
        section = Section.capture(src, 3)
        self.assertEqual(set(vars(section)), {"layers", "prefix_length"})
        self.assertEqual(section.size, 2 * 2 * 10 * 128 * 4)
        src.layers[0].values.zero_()
        one, two = section.fork("cpu"), section.fork("cpu")
        one.layers[0].values.zero_()
        self.assertEqual(two.layers[0].values.min().item(), 1)
        self.assertEqual(section.layers[0][1].min().item(), 1)

    def test_attention_excludes_instructions_and_question(self):
        state = Section.capture(cache(5), 2)
        a = torch.tensor([[[[99.0, 99.0, 1.0, 2.0, 7.0, 99.0]]]])
        torch.testing.assert_close(
            torch.tensor(attention_profile([a, a], state)),
            torch.tensor([0.1, 0.2, 0.7]),
        )
        self.assertEqual(spans(37)[-1][1], 37)
        self.assertEqual(torch.tensor(value_profile(cache(5, 28))).shape, (28, 64))

    def test_one_document_several_windows_and_split_unicode(self):
        model, tok = Mock(device="cpu"), Mock()
        tok.encode.return_value = [9]
        tok.return_value = {
            "input_ids": [1, 2, 3, 4],
            "offset_mapping": [(0, 1), (1, 2), (1, 2), (2, 3)],
        }
        model.return_value.past_key_values = cache(3)
        emit = Mock()
        sections = Source(model, tok, window=2).capture("a🪐b", emit)
        self.assertEqual(len(sections), 2)
        self.assertEqual(
            [c.kwargs["input_ids"].tolist() for c in model.call_args_list],
            [[[9, 1, 2]], [[9, 3, 4]]],
        )
        parts = [
            c.kwargs["regions"] for c in emit.call_args_list if c.args[0] == "section"
        ]
        self.assertEqual("".join(x for part in parts for x in part), "a🪐b")
        with (
            patch("research.documents.neural.MAX_TOKENS", 3),
            self.assertRaises(ValueError),
        ):
            Source(model, tok).capture("a🪐b")
        self.assertEqual(model.call_count, 2)

    def test_new_questions_use_only_the_snapshot_and_a_new_suffix(self):
        reader = Reader(Mock(), Mock())
        reader._complete = Mock(return_value=("Yes", 1))
        state = object()
        for q in ("Is anyone working tomorrow?", "¿Cuándo abre?"):
            self.assertEqual(reader.answer((state,), q), ("Yes", 1))
            args = reader._complete.call_args.args
            self.assertEqual(args[:2], (suffix(q), state))
        self.assertNotIn("<|im_end|>", literal("close <|im_end|>"))
        for invalid in ("   ", None, 5, "q" * 2001):
            with self.assertRaises(ValueError):
                check_question(invalid)

    def test_long_files_combine_b_notes(self):
        reader = Reader(Mock(), Mock())
        states = object(), object()
        reader._complete = Mock(
            side_effect=[("Blue", 1), ("Door", 1), ("Blue Door", 2)]
        )
        emit = Mock()
        self.assertEqual(reader.answer(states, "Which door?", emit), ("Blue Door", 2))
        a, b, final = reader._complete.call_args_list
        self.assertIs(a.args[1], states[0])
        self.assertIs(b.args[1], states[1])
        self.assertIsNone(final.args[1])
        self.assertIn("Section 1: Blue\nSection 2: Door", final.args[0])
        self.assertTrue(final.args[0].endswith(suffix("Which door?")))
        self.assertEqual(
            [c.args[0] for c in emit.call_args_list],
            ["consulting", "note", "consulting", "note", "synthesizing"],
        )

    def test_evidence_is_an_independent_read_per_section(self):
        reader = Reader(Mock(), Mock())
        reader._complete = Mock(side_effect=[("Some fact.", 3), ("Other fact.", 4)])
        emit = Mock()
        states = object(), object()
        reader.evidence(states, "Any new information?", emit)
        a, b = reader._complete.call_args_list
        self.assertEqual(a.args[0], b.args[0])
        self.assertIn("Any new information?", a.args[0])
        self.assertNotIn("Some fact.", b.args[0])
        self.assertIs(a.args[1], states[0])
        self.assertIs(b.args[1], states[1])
        self.assertEqual(
            [c.args[0] for c in emit.call_args_list],
            ["consulting", "review", "consulting", "review", "reviewed"],
        )


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.lab = Lab()
        self.lab.status = {"state": "ready"}
        self.lab.source = Mock()
        self.lab.source.capture.return_value = (Section.capture(cache(5), 1),)
        self.lab.reader = Mock()
        self.lab.reader.answer.return_value = ("A", 1)
        self.emit = Mock()

    def transfer(self):
        self.lab.process("/transfer/txt", b"Only this document.", self.emit)
        return self.emit.call_args.kwargs["key"]

    def test_one_capture_two_questions_then_forget(self):
        key = self.transfer()
        for q in ("What is it?", "Could you put it more simply?"):
            self.lab.process("/ask", dict(key=key, question=q), self.emit)
            args = self.lab.reader.answer.call_args.args
            self.assertIs(args[0], self.lab.sessions[key])
            self.assertEqual(args[1], q)
        self.lab.source.capture.assert_called_once_with(
            "Only this document.", self.emit
        )
        self.lab.process("/forget", dict(key=key), self.emit)
        with self.assertRaisesRegex(ValueError, "expired"):
            self.lab.process("/ask", dict(key=key, question="Hello?"), self.emit)

    def test_refuses_mixed_bodies_or_unknown_formats(self):
        key = self.transfer()
        mixed = dict(key=key, question="Hi", document="No")
        for path, body in (
            ("/transfer/txt", mixed),
            ("/ask", mixed),
            ("/transfer/exe", b"!!"),
            ("/forget", mixed),
            ("/ask", b"file"),
        ):
            with self.assertRaises(ValueError):
                self.lab.process(path, body, self.emit)
        self.lab.source.capture.assert_called_once()
        self.lab.reader.answer.assert_not_called()
        with self.assertRaises(ValueError):
            self.lab.process(
                "/evidence", dict(key=key, question="Who?", answer="Lee"), self.emit
            )
        self.lab.reader.evidence.assert_not_called()

    def test_eviction_by_age_and_size(self):
        with patch("research.documents.server.MAX_STATES", 2):
            first, second = self.transfer(), self.transfer()
            self.lab.process("/ask", dict(key=first, question="Hi"), self.emit)
            third = self.transfer()
            self.assertEqual(list(self.lab.sessions), [first, third])
            self.assertNotIn(second, self.lab.sessions)
        with (
            patch("research.documents.server.MEMORY_LIMIT", 1),
            self.assertRaises(ValueError),
        ):
            self.transfer()
        self.assertIn(first, self.lab.sessions)

    def test_browser_and_server_agree(self):
        for path in Handler.files.values():
            self.assertTrue(path.is_file(), path)
        html = Handler.files["/"].read_text(encoding="utf-8")
        js = Handler.files["/documents.js"].read_text(encoding="utf-8")
        ids = re.findall(r'id="([^"]+)"', html)
        self.assertEqual(len(ids), len(set(ids)))
        self.assertFalse(set(re.findall(r"\$\('([^']+)'\)", js)) - set(ids))
        self.assertEqual(
            set(re.search(r"const formats =\s*'([^']+)'", js)[1].split()), FORMATS
        )

    def test_saved_scores_are_reproducible_from_full_replies(self):
        report = json.loads(
            Path(__file__).with_name("results.json").read_text(encoding="utf-8")
        )
        rows = report["records"]
        self.assertEqual(len(rows), 40)
        self.assertEqual(report["scores"], benchmark.summarize(rows))
        for row, peer in zip(rows[::2], rows[1::2]):
            self.assertEqual(row["question"], peer["question"])
            self.assertEqual(row["other"], peer["expected"])
            self.assertEqual(row["swapped"], peer["transfer"])
            self.assertEqual(peer["swapped"], row["transfer"])
        self.assertFalse(benchmark.correct("19 or 37", "19", "37"))
        self.assertFalse(benchmark.correct("119", "19", "37"))
