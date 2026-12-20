"""Short-lived, authenticated presentation data from the running UiPath robot."""
import base64
import binascii
import re
import threading
import time
from datetime import datetime, timezone

MAX_PDF = 4 * 1024 * 1024
MAX_TEXT = 60000
TTL = 30 * 60
LOCK = threading.Lock()
latest = None

def _now():
    return datetime.now(timezone.utc).isoformat()

def _current():
    global latest
    if latest and time.monotonic() - latest["touched"] > TTL:
        latest = None
    return latest

def _milliseconds(value):
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not 0 <= value <= 3_600_000:
        return None
    return round(value)

def publish(action, data):
    global latest
    if not isinstance(data, dict):
        raise ValueError("Invalid inspector event")
    doc_id = data.get("documentId")
    if not isinstance(doc_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", doc_id):
        raise ValueError("Invalid document ID")
    with LOCK:
        current = _current()
        if action == "start":
            name = data.get("sourceFile")
            if not isinstance(name, str) or not 1 <= len(name) <= 255 or not name.lower().endswith(".pdf") or "/" in name or "\\" in name:
                raise ValueError("Invalid PDF filename")
            encoded = data.get("pdfBase64")
            pdf = None
            if encoded:
                if not isinstance(encoded, str) or len(encoded) > ((MAX_PDF + 2) // 3) * 4:
                    raise ValueError("PDF preview too large")
                try:
                    pdf = base64.b64decode(encoded, validate=True)
                except (ValueError, binascii.Error):
                    raise ValueError("Invalid PDF data")
                if len(pdf) > MAX_PDF or b"%PDF-" not in pdf[:1024]:
                    raise ValueError("Invalid PDF preview")
            latest = {
                "documentId": doc_id, "sourceFile": name, "phase": "downloaded",
                "pdf": pdf, "pdfAvailable": pdf is not None, "ocrText": "",
                "ocrMs": None, "items": [], "extractionMs": None,
                "model": None, "method": None, "providerMs": None,
                "resultMessage": "", "updatedAt": _now(), "touched": time.monotonic()
            }
        else:
            if current is None or current["documentId"] != doc_id:
                return False
            if action == "ocr":
                text = data.get("text")
                if not isinstance(text, str):
                    raise ValueError("Invalid OCR text")
                current.update(phase="ocr", ocrText=text[:MAX_TEXT],
                               textTruncated=len(text)>MAX_TEXT,
                               ocrMs=_milliseconds(data.get("ocrMs")))
            elif action == "result":
                records = data.get("items")
                if not isinstance(records, list) or not 1 <= len(records) <= 50 or not all(isinstance(item, dict) for item in records):
                    raise ValueError("Invalid extracted items")
                fields = ("name","type","category","location","date","noticeDate","dateBasis","description","reviewFlags","extractionMethod","extractionModel","extractionDurationMs")
                items = [{key:item[key] for key in fields if key in item} for item in records]
                ai = [item for item in items if item.get("extractionMethod") == "AI"]
                current.update(phase="complete", items=items,
                               method="AI" if len(ai)==len(items) else ("Mixed" if ai else "Rules"),
                               model=ai[0].get("extractionModel") if ai else None,
                               providerMs=_milliseconds(ai[0].get("extractionDurationMs")) if ai else None,
                               extractionMs=_milliseconds(data.get("extractionMs")),
                               resultMessage=str(data.get("resultMessage",""))[:300])
            else:
                raise ValueError("Unknown inspector action")
            current["updatedAt"] = _now()
            current["touched"] = time.monotonic()
        return True

def snapshot():
    with LOCK:
        current = _current()
        if current is None:
            return {"active": False}
        return {"active": True, **{key:value for key,value in current.items() if key not in ("pdf","touched")}}

def pdf_bytes(document_id):
    with LOCK:
        current = _current()
        if current is not None and current["documentId"] == document_id:
            return current["pdf"]
        return None
