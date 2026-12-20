from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os, json, sqlite3, hmac, hashlib, secrets, time, threading, uuid
import ai_extract
import inspector
from urllib.error import HTTPError, URLError
from contextlib import contextmanager
from datetime import datetime, timezone, date
from urllib.parse import urlsplit, parse_qs

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("FINDIT_DB", str(ROOT / "findit.sqlite3")))
TOKEN = os.environ.get("FINDIT_API_TOKEN", "")
ORIGIN = os.environ.get("FINDIT_WEB_ORIGIN", "")
STAGES = ["email", "download", "ocr", "listing"]

ADMIN_HASH = os.environ.get("FINDIT_ADMIN_PASSWORD_HASH", "")
ADMIN_SESSION_SECONDS = 2 * 60 * 60
ADMIN_SESSIONS = {}
ADMIN_LOCK = threading.Lock()
LOGIN_ATTEMPTS = []
CATEGORIES = {"Electronics", "ID Cards", "Books", "Accessories", "Bottles", "Other"}

def verify_password(password):
    if not ADMIN_HASH or not isinstance(password, str) or not 1 <= len(password) <= 256:
        return False
    try:
        salt, expected = ADMIN_HASH.split(":", 1)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 200000).hex()
        return hmac.compare_digest(actual, expected)
    except ValueError:
        return False

def issue_session():
    token = secrets.token_urlsafe(32)
    now = time.monotonic()
    with ADMIN_LOCK:
        for key, expires in list(ADMIN_SESSIONS.items()):
            if expires <= now:
                ADMIN_SESSIONS.pop(key, None)
        ADMIN_SESSIONS[token] = now + ADMIN_SESSION_SECONDS
    return token

def admin_session(header):
    if not header.startswith("Bearer "):
        return None
    token = header.removeprefix("Bearer ")
    with ADMIN_LOCK:
        if ADMIN_SESSIONS.get(token, 0) > time.monotonic():
            return token
        ADMIN_SESSIONS.pop(token, None)
    return None

def validate_edit(data):
    if not isinstance(data, dict):
        raise ValueError("Invalid report")
    clean = {}
    for key, limit in (("name", 200), ("location", 300), ("description", 2000)):
        value = data.get(key, "")
        if not isinstance(value, str) or len(value) > limit:
            raise ValueError("Invalid " + key)
        clean[key] = value.strip()
    if not clean["name"]:
        raise ValueError("Item name is required")
    if data.get("type") not in ("Lost", "Found") or data.get("category") not in CATEGORIES:
        raise ValueError("Invalid category or status")
    clean["type"] = data["type"]
    clean["category"] = data["category"]
    value = data.get("date") or None
    if value is not None:
        if not isinstance(value, str) or len(value) != 10:
            raise ValueError("Use a valid date")
        date.fromisoformat(value)
    clean["date"] = value
    return clean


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
        parsed = urlsplit(self.path)
        path = parsed.path
        if path in ("/api/admin/inspector", "/api/admin/inspector/pdf"):
            if not admin_session(self.headers.get("Authorization", "")):
                return self.reply(401, {"error": "Admin login required"})
            if path == "/api/admin/inspector":
                return self.reply(200, inspector.snapshot())
            doc_id = parse_qs(parsed.query).get("documentId", [""])[0]
            pdf = inspector.pdf_bytes(doc_id)
            if pdf is None:
                return self.reply(404, {"error": "PDF preview unavailable"})
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(pdf)))
            self.end_headers()
            self.wfile.write(pdf)
            return
        if path not in ("/api/listings", "/api/status", "/api/health"):
            return self.reply(404, {"error":"Unknown endpoint"})
        with connect() as db:
            if path == "/api/health":
                return self.reply(200, {"ok": True, "aiEnabled": bool(os.environ.get("GROQ_API_KEY"))})
            if path == "/api/listings":
                return self.reply(200, [json.loads(row[0]) for row in db.execute("SELECT data FROM listings ORDER BY rowid DESC")])
            row = db.execute("SELECT data FROM status WHERE id=1").fetchone()
            return self.reply(200, json.loads(row[0]) if row else {"state":"waiting","stage":None,"completed":[],"message":"Waiting for UiPath","updatedAt":None})

    def do_admin(self, path):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 16000:
                raise ValueError("Invalid request body")
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("Invalid request")
            if path == "/api/admin/login":
                now = time.monotonic()
                with ADMIN_LOCK:
                    LOGIN_ATTEMPTS[:] = [attempt for attempt in LOGIN_ATTEMPTS if now-attempt < 60]
                    if len(LOGIN_ATTEMPTS) >= 10:
                        return self.reply(429, {"error": "Too many login attempts. Try again in a minute."})
                    LOGIN_ATTEMPTS.append(now)
                if not ADMIN_HASH:
                    return self.reply(503, {"error": "Admin login is not configured"})
                if not verify_password(data.get("password")):
                    return self.reply(401, {"error": "Incorrect password"})
                return self.reply(200, {"token": issue_session(), "expiresIn": ADMIN_SESSION_SECONDS})
            token = admin_session(self.headers.get("Authorization", ""))
            if not token:
                return self.reply(401, {"error": "Admin login required"})
            if path == "/api/admin/logout":
                with ADMIN_LOCK:
                    ADMIN_SESSIONS.pop(token, None)
                return self.reply(200, {"ok": True})
            if path not in ("/api/admin/create", "/api/admin/update", "/api/admin/delete"):
                return self.reply(404, {"error": "Unknown admin endpoint"})
            with connect() as db:
                if path == "/api/admin/create":
                    item = validate_edit(data)
                    item["sourceId"] = "manual:" + uuid.uuid4().hex
                    item["dateBasis"] = "Event date" if item["date"] else None
                    db.execute("INSERT INTO listings(id,data) VALUES (?,?)", (item["sourceId"], json.dumps(item)))
                    db.commit()
                    return self.reply(201, item)
                item_id = data.get("sourceId")
                if not isinstance(item_id, str) or not item_id or len(item_id) > 300:
                    raise ValueError("Invalid listing ID")
                row = db.execute("SELECT data FROM listings WHERE id=?", (item_id,)).fetchone()
                if row is None:
                    return self.reply(404, {"error": "Listing no longer exists"})
                if path == "/api/admin/delete":
                    db.execute("DELETE FROM listings WHERE id=?", (item_id,))
                    db.commit()
                    return self.reply(200, {"ok": True})
                item = json.loads(row[0])
                updates = validate_edit(data)
                if updates["date"] != item.get("date"):
                    updates["dateBasis"] = "Admin edited date" if updates["date"] else None
                item.update(updates)
                db.execute("UPDATE listings SET data=? WHERE id=?", (json.dumps(item), item_id))
                db.commit()
                return self.reply(200, item)
        except (ValueError, TypeError, KeyError):
            return self.reply(400, {"error": "Invalid report fields"})

    def do_POST(self):
        path = urlsplit(self.path).path
        if path.startswith("/api/admin/"):
            return self.do_admin(path)
        inspector_actions = {"/api/inspector/start": "start", "/api/inspector/ocr": "ocr", "/api/inspector/result": "result"}
        if path not in ("/api/listings", "/api/status", "/api/extract") and path not in inspector_actions:
            return self.reply(404, {"error":"Unknown endpoint"})
        if not TOKEN or not hmac.compare_digest(self.headers.get("Authorization",""), "Bearer " + TOKEN):
            return self.reply(401, {"error":"Unauthorized"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            limit = 6_000_000 if path == "/api/inspector/start" else 2_000_000
            if not 0 < length <= limit:
                raise ValueError("Invalid body length")
            data = json.loads(self.rfile.read(length))
            if path in inspector_actions:
                if not inspector.publish(inspector_actions[path], data):
                    return self.reply(409, {"error": "Inspector document changed"})
                return self.reply(200, {"ok": True})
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
                    before = db.total_changes
                    db.executemany(
                        "INSERT INTO listings(id,data) VALUES (?,?) ON CONFLICT(id) DO NOTHING",
                        [(item["sourceId"], json.dumps(item)) for item in data]
                    )
                    inserted = db.total_changes - before
                    result = {"accepted": len(data), "inserted": inserted, "duplicates": len(data) - inserted}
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
