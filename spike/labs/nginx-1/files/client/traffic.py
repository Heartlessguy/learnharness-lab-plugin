import json
import random
import time
import urllib.error
import urllib.request

BASE = "http://web:8080"
USERS = ["ivan", "olga", "petr", "anna", "sergey"]


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            r.read()
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception as e:
        return f"ERR {e.__class__.__name__}"


print("traffic generator started", flush=True)
while True:
    if random.random() < 0.5:
        st = call("GET", "/api/products")
        print(time.strftime("%H:%M:%S"), "GET  /api/products        ->", st, flush=True)
    else:
        u = random.choice(USERS)
        st = call("POST", "/api/login", {"user": u})
        print(time.strftime("%H:%M:%S"), f"POST /api/login user={u:<7}->", st, flush=True)
    time.sleep(1.5)
