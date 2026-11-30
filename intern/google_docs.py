"""Reading the band's Google Doc (the lyrics import, see lyrics_import.py)
through its public export link (docs.google.com/.../export?format=html)
rather than the Drive API, so no OAuth or service account is needed. That
only works while the doc's sharing settings let viewers download, copy and
print.
"""

import re

import requests

DOC_ID_RE = re.compile(r"/d/([a-zA-Z0-9_-]+)")
EXPORT_URL = "https://docs.google.com/document/d/{doc_id}/export?format=html"


class GoogleDocError(Exception):
    """Raised when a doc can't be fetched."""


def extract_doc_id(url_or_id: str) -> str:
    url_or_id = url_or_id.strip()
    match = DOC_ID_RE.search(url_or_id)
    if match:
        return match.group(1)
    if "/" in url_or_id or "." in url_or_id:
        raise GoogleDocError("Couldn't find a document ID in that link.")
    return url_or_id


def fetch_html(url_or_id: str) -> str:
    """The doc as HTML, through its public export link. Raises
    GoogleDocError when Google refuses or the link is wrong."""
    doc_id = extract_doc_id(url_or_id)
    try:
        resp = requests.get(EXPORT_URL.format(doc_id=doc_id), timeout=30)
    except requests.RequestException as exc:
        raise GoogleDocError(f"Couldn't reach Google Docs: {exc}") from exc

    if resp.status_code == 403:
        raise GoogleDocError(
            "Google Docs refused the export (403). Make sure the doc's "
            "sharing settings allow viewers to download/copy/print."
        )
    if resp.status_code != 200 or b"<html" not in resp.content[:2000].lower():
        raise GoogleDocError(
            f"Export failed (status {resp.status_code}). Check the link is "
            "correct and set to 'Anyone with the link can view'."
        )
    return resp.content.decode("utf-8", errors="replace")
