"""Check an actual Coach Desk browser download against its family preview."""
import json
import re
import sys
import unicodedata
from pathlib import Path

from pypdf import PdfReader


def words(text):
    return " ".join(unicodedata.normalize("NFC", text).split())


def verify(pdf_path, preview_path):
    preview = json.loads(Path(preview_path).read_text(encoding="utf-8-sig"))
    sections = preview["sections"]
    assert [s["heading"] for s in sections] == [
        "Match observations", "Strengths", "Training priority", "Next-game progress"
    ]
    expected = [preview["brand"], preview["title"]]
    for section in sections:
        expected.extend([section["heading"], section["text"]])

    reader = PdfReader(pdf_path, strict=True)
    assert len(reader.pages) == 1, "The player’s report should fit on one page"
    extracted = words(reader.pages[0].extract_text())
    assert extracted == words(" ".join(expected)), "Downloaded text differs from the visible family preview"

    catalog = reader.trailer["/Root"]
    assert not reader.attachments
    assert not set(catalog).intersection({
        "/AcroForm", "/AA", "/OpenAction", "/Metadata", "/OCProperties", "/Outlines", "/AF"
    }), "The family PDF contains an unexpected action, layer or extra content"
    assert not catalog.get("/Names"), "The family PDF should not contain attached files or scripts"
    for page in reader.pages:
        assert not any(page.get(key) for key in ("/Annots", "/AA", "/Metadata", "/AF", "/PieceInfo"))
    # PDF applications may set neutral producer/date labels. The only
    # player-specific metadata we permit is the already-visible name/title.
    for key, raw in (reader.metadata or {}).items():
        value = str(raw)
        if key in ("/CreationDate", "/ModDate"):
            assert re.fullmatch(r"D:\d{14}(?:Z|[+-]\d{2}'?\d{2}'?)?", value)
        elif key == "/Title":
            assert value in (preview["title"], preview["title"] + " - Parent match report", "Parent match report")
        else:
            assert key in ("/Producer", "/Creator", "/Author")
            assert value in ("Star Soccer", "Coach Desk", "Star Soccer Coach Desk", "pdf-lib (https://github.com/Hopding/pdf-lib)")
    print(f"{Path(pdf_path).name}: one page, all four preview sections match, no attachments or staff fields.")


if __name__ == "__main__":
    verify(*sys.argv[1:])
