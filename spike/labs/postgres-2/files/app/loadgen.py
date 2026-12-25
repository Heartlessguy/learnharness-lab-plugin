import json
import os
import random
import time
import urllib.request

URL = os.environ.get("APP_URL", "http://app:8080")

while True:
    cid = random.randint(1, 20000)
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(f"{URL}/api/orders?id={cid}", timeout=30) as r:
            data = json.loads(r.read())
        total = (time.perf_counter() - t0) * 1000
        print(f"customer={cid} orders={data['orders']} query_ms={data['query_ms']} page_ms={total:.1f}")
    except Exception as e:
        print(f"customer={cid} error={e}")
    time.sleep(1)
