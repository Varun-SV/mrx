"""Bounded local text extraction. No file names, network requests or external references."""

from functools import lru_cache
from html.parser import HTMLParser
from io import BytesIO
from pathlib import Path
import re
from zipfile import ZipFile

MAX_FILE = 16 * 1024 * 1024
MAX_CHARS = 500_000
MAX_PAGES = 256
TEXT = {
    "txt",
    "text",
    "md",
    "markdown",
    "rst",
    "html",
    "htm",
    "xml",
    "csv",
    "tsv",
    "json",
    "jsonl",
    "log",
    "yaml",
    "yml",
    "tex",
    "py",
    "js",
    "sql",
}
PICTURES = {"jpg", "jpeg", "png", "webp", "bmp", "tif", "tiff"}
OFFICE = {"docx", "pptx", "xlsx", "odt"}
FORMATS = TEXT | OFFICE | PICTURES | {"pdf"}


class HTMLText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.hidden = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "head", "template"):
            self.hidden += 1
        if tag in (
            "p",
            "div",
            "li",
            "br",
            "tr",
            "h1",
            "h2",
            "h3",
            "article",
            "section",
        ):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "head", "template"):
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data + " ")


def plain(data, kind):
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = data.decode("utf-16")
    else:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = data.decode("cp1252")
    if "\x00" in text:
        raise ValueError(
            "This looks like a binary file. Choose a supported document or paste its text."
        )
    if kind in ("htm", "html"):
        parser = HTMLText()
        parser.feed(text)
        parser.close()
        return "".join(parser.parts)
    return text


def office(data, kind):
    from defusedxml.ElementTree import fromstring

    with ZipFile(BytesIO(data)) as archive:
        members = archive.infolist()
        if len(members) > 4096 or sum(i.file_size for i in members) > 64 * 1024 * 1024:
            raise ValueError(
                "The expanded Office file exceeds the local extraction limit."
            )
        if kind == "xlsx":
            from openpyxl import load_workbook

            book = load_workbook(
                BytesIO(data), read_only=True, data_only=True, keep_links=False
            )
            try:
                for sheet in book:
                    yield sheet.title
                    if (sheet.max_row or 1) * (sheet.max_column or 1) > 1_000_000:
                        raise ValueError(
                            "This sheet is too large. Export the relevant rows as CSV."
                        )
                    for row in sheet.iter_rows(values_only=True):
                        yield "\t".join(
                            "" if v is None else str(v) for v in row
                        ).rstrip()
            finally:
                book.close()
            return
        if kind == "pptx":
            names = sorted(
                (
                    p
                    for p in archive.namelist()
                    if re.fullmatch(r"ppt/slides/slide\d+\.xml", p)
                ),
                key=lambda p: int(re.search(r"\d+", p).group()),
            )
        else:
            names = ["word/document.xml" if kind == "docx" else "content.xml"]
        for i, name in enumerate(names, 1):
            if kind == "pptx":
                yield f"[Slide {i}]"
            for item in fromstring(archive.read(name)).iter():
                if item.tag.rsplit("}", 1)[-1] in ("p", "h"):
                    yield "".join(item.itertext())


@lru_cache(maxsize=1)
def ocr_engine():
    import rapidocr

    folder = Path(rapidocr.__file__).parent / "models"
    paths = {
        "Det.model_path": "ch_PP-OCRv4_det_infer.onnx",
        "Cls.model_path": "ch_ppocr_mobile_v2.0_cls_infer.onnx",
        "Rec.model_path": "ch_PP-OCRv4_rec_infer.onnx",
    }
    if not all((folder / f).is_file() for f in paths.values()):
        raise ValueError(
            "Missing offline OCR weights. Install the document requirements or paste the text."
        )
    return rapidocr.RapidOCR(
        params={
            **{k: str(folder / f) for k, f in paths.items()},
            "Global.log_level": "error",
        }
    )


def ocr(image):
    result = ocr_engine()(image.convert("RGB"))
    return "\n".join(result.txts or ())


def pdf(data, emit):
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(data)
    try:
        if len(document) > MAX_PAGES:
            raise ValueError(f"Please split PDFs longer than {MAX_PAGES} pages.")
        for i in range(len(document)):
            page = document[i]
            try:
                textpage = page.get_textpage()
                text = textpage.get_text_bounded().strip()
                textpage.close()
                emit("page", number=i + 1, total=len(document), ocr=not text)
                if not text:
                    scale = min(2.5, 2000 / max(1, *page.get_size()))
                    bitmap = page.render(scale=scale)
                    text = ocr(bitmap.to_pil())
                    bitmap.close()
                if text:
                    yield f"[Page {i + 1}]\n{text}"
                else:
                    emit("skipped", number=i + 1)
            finally:
                page.close()
    finally:
        document.close()


def extract(kind, data, emit=lambda *a, **kw: None):
    if kind not in FORMATS or not 0 < len(data) <= MAX_FILE:
        raise ValueError("Choose a supported nonempty file up to 16 MiB.")
    try:
        if kind in TEXT:
            pieces = [plain(data, kind)]
        elif kind in OFFICE:
            pieces = office(data, kind)
        elif kind == "pdf":
            pieces = pdf(data, emit)
        else:
            from PIL import Image, ImageOps

            with Image.open(
                BytesIO(data), formats=["JPEG", "PNG", "WEBP", "BMP", "TIFF"]
            ) as image:
                if (
                    image.width * image.height > 25_000_000
                    or getattr(image, "n_frames", 1) > 1
                ):
                    raise ValueError("Use a single image up to 25 megapixels.")
                emit("page", number=1, total=1, ocr=True)
                pieces = [ocr(ImageOps.exif_transpose(image))]
        size = 0
        lines = []
        for piece in pieces:
            size += len(piece) + 1
            if size > MAX_CHARS:
                raise ValueError(
                    "Extracted text is too long. Please split the document."
                )
            if piece.strip():
                lines.append(piece)
        text = "\n".join(lines).strip().replace("\r\n", "\n")
        if not text:
            raise ValueError(
                "No readable text found. Try a clearer scan or paste the text."
            )
        return text
    except ImportError as exc:
        raise ValueError(
            "Missing a document reader. Install research/documents/requirements.txt."
        ) from exc
    except (ValueError, ConnectionError):
        raise
    except Exception as exc:
        raise ValueError(
            "Could not read this document. Check the file type or export an unlocked copy."
        ) from exc
