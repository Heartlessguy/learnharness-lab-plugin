import json
import sys
import urllib.error
import urllib.request

BASE = "http://web:8080"


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            r.read()
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception as e:
        return f"ERR {e.__class__.__name__}"


mode = sys.argv[1] if len(sys.argv) > 1 else "all"
results = []
if mode in ("products", "all"):
    for _ in range(4):
        results.append(("GET /api/products", call("GET", "/api/products")))
users = []
if mode == "all":
    users = ["ivan", "olga", "petr", "anna", "sergey"]
elif mode not in ("products",):
    users = mode.split(",")
for u in users:
    for _ in range(2):
        results.append((f"POST /api/login user={u}", call("POST", "/api/login", {"user": u})))

bad = 0
for name, st in results:
    print(f"{name:<32} -> {st}")
    if st != 200:
        bad += 1
print(f"OK {len(results) - bad}/{len(results)}")
sys.exit(1 if bad else 0)
