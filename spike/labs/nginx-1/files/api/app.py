import base64
import hashlib
import hmac
import json
import sys
import time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

SECRET = b"shop-demo-secret"
COOKIE_NAME = "shop_session"
CHUNK = 3800

USERS = {
    "ivan": "customer",
    "olga": "customer",
    "petr": "manager",
    "anna": "admin",
    "sergey": "admin",
}

SITES = ["msk", "spb", "ekb", "nsk", "kzn", "nnv", "sam", "rnd", "ufa", "krd", "vrn", "prm"]
RESOURCES = ["catalog", "prices", "stock", "orders", "returns", "suppliers",
             "reports", "users", "promo", "delivery", "invoices", "reviews"]
ACTIONS = ["read", "create", "update", "delete", "export", "approve"]

PRODUCTS = [
    {"id": 1, "name": "Чайник электрический", "price": 2490},
    {"id": 2, "name": "Кофемолка", "price": 3190},
    {"id": 3, "name": "Тостер", "price": 1990},
    {"id": 4, "name": "Блендер", "price": 4590},
    {"id": 5, "name": "Мультиварка", "price": 6990},
]


def permissions(role):
    if role == "customer":
        return ["orders:own:read", "orders:own:create", "profile:own:update"]
    if role == "manager":
        sites, actions = SITES[:2], ACTIONS[:4]
    else:
        sites, actions = SITES, ACTIONS
    return [f"{r}:{s}:{a}" for r in RESOURCES for s in sites for a in actions]


def make_session(user, role):
    payload = {
        "sub": user,
        "role": role,
        "perms": permissions(role),
        "iat": int(time.time()),
        "exp": int(time.time()) + 3600,
    }
    body = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()
    sig = hmac.new(SECRET, body.encode(), hashlib.sha256).hexdigest()
    token = body + "." + sig
    return [token[i:i + CHUNK] for i in range(0, len(token), CHUNK)]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "shop-api/2.4"

    def log_message(self, fmt, *args):
        pass

    def log(self, msg):
        print(time.strftime("%H:%M:%S"), msg, flush=True)

    def send_json(self, code, obj, cookies=()):
        data = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for c in cookies:
            self.send_header("Set-Cookie", c)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            self.send_json(200, {"status": "ok"})
        elif path == "/api/products":
            self.send_json(200, PRODUCTS)
            self.log("GET /api/products -> 200")
        else:
            self.send_json(404, {"error": "not found"})

    def do_POST(self):
        u = urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        if u.path != "/api/login":
            self.send_json(404, {"error": "not found"})
            return
        user = None
        try:
            if raw:
                user = json.loads(raw.decode()).get("user")
        except Exception:
            user = None
        if not user:
            user = (parse_qs(u.query).get("user") or [None])[0]
        role = USERS.get(user or "")
        if not role:
            self.send_json(401, {"error": "unknown user"})
            self.log(f"POST /api/login user={user} -> 401")
            return
        chunks = make_session(user, role)
        cookies = [f"{COOKIE_NAME}.{i}={c}; Path=/; HttpOnly; SameSite=Lax"
                   for i, c in enumerate(chunks)]
        self.send_json(200, {"user": user, "role": role, "welcome": f"Здравствуйте, {user}!"}, cookies)
        self.log(f"POST /api/login user={user} role={role} -> 200")


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("0.0.0.0", 8000), Handler)
    print("shop-api listening on :8000", flush=True)
    srv.serve_forever()
