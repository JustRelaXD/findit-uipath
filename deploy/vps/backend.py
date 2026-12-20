from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os, json, sqlite3, hmac
import ai_extract
from urllib.error import HTTPError, URLError
from contextlib import contextmanager
from datetime import datetime, timezone
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("FINDIT_DB", str(ROOT / "findit.sqlite3")))
TOKEN = os.environ.get("FINDIT_API_TOKEN", "")
ORIGIN = os.environ.get("FINDIT_WEB_ORIGIN", "")
STAGES = ["email", "download", "ocr", "listing"]

@contextmanager
def connect():
    db = sqlite3.connect(DB, timeout=10)
    try:
        with db:
            db.execute("CREATE TABLE IF NOT EXISTS listings (id TEXT PRIMARY KEY, data TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS status (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)")
            yield db
    finally:
        db.close()

class Handler(BaseHTTPRequestHandler):

    def end_headers(self):
        if ORIGIN and self.headers.get("Origin") == ORIGIN:
            self.send_header("Access-Control-Allow-Origin", ORIGIN)
            self.send_header("Vary", "Origin")
        super().end_headers()

    def reply(self, code, body):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path not in ("/api/listings", "/api/status", "/api/health"):
            return self.reply(404, {"error":"Unknown endpoint"})
        with connect() as db:
            if path == "/api/health":
                return self.reply(200, {"ok": True, "aiEnabled": bool(os.environ.get("GROQ_API_KEY"))})
            if path == "/api/listings":
                return self.reply(200, [json.loads(row[0]) for row in db.execute("SELECT data FROM listings ORDER BY rowid DESC")])
            row = db.execute("SELECT data FROM status WHERE id=1").fetchone()
            return self.reply(200, json.loads(row[0]) if row else {"state":"waiting","stage":None,"completed":[],"message":"Waiting for UiPath","updatedAt":None})

    def do_POST(self):
        path = urlsplit(self.path).path
        if path not in ("/api/listings", "/api/status", "/api/extract"):
            return self.reply(404, {"error":"Unknown endpoint"})
        if not TOKEN or not hmac.compare_digest(self.headers.get("Authorization",""), "Bearer " + TOKEN):
            return self.reply(401, {"error":"Unauthorized"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 2_000_000:
                raise ValueError("Invalid body length")
            data = json.loads(self.rfile.read(length))
            if path == "/api/extract":
                try:
                    return self.reply(200, ai_extract.extract(data["text"], data["sourceFile"], data["sha256"]))
                except ValueError as exc:
                    return self.reply(422, {"error": str(exc)})
                except HTTPError as exc:
                    print("Groq HTTP error:", exc.code, flush=True)
                    return self.reply(503, {"error": "Groq request failed", "providerStatus": exc.code})
                except URLError:
                    return self.reply(503, {"error": "Groq network unavailable"})
                except RuntimeError:
                    return self.reply(503, {"error": "Groq API key missing"})
                except Exception as exc:
                    print("Groq response processing error:", type(exc).__name__, flush=True)
                    return self.reply(503, {"error": "AI extraction unavailable; use local rules"})
            with connect() as db:
                if path == "/api/listings":
                    if not isinstance(data,list) or not data:
                        raise ValueError("Expected nonempty listing array")
                    for item in data:
                        if not isinstance(item,dict) or not all(isinstance(item.get(k),str) and item[k] for k in ("sourceId","name","type","category")) or item["type"] not in ("Lost","Found"):
                            raise ValueError("Invalid listing")
                    db.executemany("INSERT INTO listings VALUES (?,?) ON CONFLICT(id) DO NOTHING", [(item["sourceId"],json.dumps(item)) for item in data])
                    result = {"accepted": len(data)}
                else:
                    done = data.get("completed")
                    state = data.get("state")
                    stage = data.get("stage")
                    if not isinstance(done,list) or done != STAGES[:len(done)] or state not in ("waiting","running","error","complete","blocked"):
                        raise ValueError("Invalid status")
                    if state in ("running","error") and (len(done)>=len(STAGES) or stage!=STAGES[len(done)]):
                        raise ValueError("Invalid current stage")
                    if state=="complete" and done!=STAGES:
                        raise ValueError("Incomplete stages")
                    data["updatedAt"] = datetime.now(timezone.utc).isoformat()
                    db.execute("INSERT INTO status VALUES (1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", (json.dumps(data),))
                    result = {"ok": True}
            return self.reply(200,result)
        except (ValueError, TypeError, AttributeError, KeyError) as exc:
            return self.reply(400, {"error": str(exc)})

if __name__ == "__main__":
    if not TOKEN:
        raise SystemExit("Set FINDIT_API_TOKEN first")
    with ThreadingHTTPServer((os.environ.get("FINDIT_HOST", "127.0.0.1"), int(os.environ.get("FINDIT_PORT","8767"))), Handler) as server:
        print("FindIt API listening", flush=True)
        server.serve_forever()
