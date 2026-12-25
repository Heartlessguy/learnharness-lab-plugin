import json, os, sys, time, uuid
from confluent_kafka import Producer

BOOTSTRAP = os.environ.get("BOOTSTRAP", "kafka:9092")
LOG = "/tmp/received.log"
token = f"check-{uuid.uuid4().hex[:12]}"

p = Producer({"bootstrap.servers": BOOTSTRAP, "client.id": "check"})
p.produce("orders", json.dumps({"id": token, "amount": 1}).encode())
if p.flush(10) != 0:
    print("could not send test order")
    sys.exit(2)
print(f"sent {token}")

deadline = time.time() + 20
while time.time() < deadline:
    try:
        with open(LOG) as f:
            if any(line.strip() == token for line in f):
                print(f"DELIVERED {token}")
                sys.exit(0)
    except FileNotFoundError:
        pass
    time.sleep(0.5)
print(f"NOT DELIVERED {token} within 20s")
sys.exit(1)
