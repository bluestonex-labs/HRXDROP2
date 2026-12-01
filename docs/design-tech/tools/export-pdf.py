"""Exports the design document to PDF with LibreOffice and works out its contents' page numbers.

    python3 docs/design-tech/tools/export-pdf.py in.docx out.pdf [toc.json]

Converts with a headless LibreOffice (soffice --convert-to pdf) and, when asked, writes the
contents entries [(level, text, page)] to toc.json, so build-design-doc.py can put them into
the .docx as the contents field's shown result. The pages are found by looking each Heading 1
and Heading 2 up in the PDF, in order, after the contents page.

The HRX document's export-pdf.py does the same through LibreOffice's Python bridge (uno);
this one needs only soffice, python-docx and PyMuPDF, because LibreOffice's own Python is
stopped by macOS on this machine. Run it with the same Python as build-design-doc.py.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

import pymupdf
from docx import Document


def soffice():
    mac = "/Applications/LibreOffice.app/Contents/MacOS/soffice"
    return os.environ.get("SOFFICE") or (mac if os.path.exists(mac) else shutil.which("soffice"))


def convert(source, target):
    folder = tempfile.mkdtemp()
    profile = "file://" + os.path.join(tempfile.gettempdir(), "supportx-doc-lo-profile")
    subprocess.run([soffice(), "--headless", "--norestore", "-env:UserInstallation=" + profile,
                    "--convert-to", "pdf", "--outdir", folder, os.path.abspath(source)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    produced = os.path.join(folder, os.path.splitext(os.path.basename(source))[0] + ".pdf")
    shutil.move(produced, target)
    shutil.rmtree(folder, ignore_errors=True)
    print("Wrote " + target)


def squash(text):
    return re.sub(r"\s+", " ", text).strip()


def contents_entries(source, pdf_path):
    headings = [(1 if paragraph.style.name == "Heading 1" else 2, paragraph.text.strip())
                for paragraph in Document(source).paragraphs
                if paragraph.style.name in ("Heading 1", "Heading 2") and paragraph.text.strip()]
    pages = [squash(page.get_text()) for page in pymupdf.open(pdf_path)]
    if not headings:
        return []
    # The first heading also appears on the contents page: its last occurrence is the real one
    first = squash(headings[0][1])
    start = max(index for index, text in enumerate(pages) if first in text)
    entries = []
    for level, text in headings:
        wanted = squash(text)
        page = next((index for index in range(start, len(pages)) if wanted in pages[index]), None)
        if page is None:
            raise RuntimeError("Heading not found in the PDF: " + text)
        start = page
        entries.append([level, text, str(page + 1)])
    return entries


def main(source, target, toc_path=None):
    convert(source, target)
    if toc_path:
        entries = contents_entries(source, target)
        with open(toc_path, "w") as file:
            json.dump(entries, file, indent=1)
        print("Contents entries: %d" % len(entries))


if __name__ == "__main__":
    main(*sys.argv[1:])
