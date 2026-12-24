"""Show messages arriving in a topic.

usage: python peek.py --topic orders [--group NAME]
"""
import argparse, os, signal, sys, uuid
from confluent_kafka import Consumer

ap = argparse.ArgumentParser()
ap.add_argument("--topic", required=True)
ap.add_argument("--group", default=f"peek-{uuid.uuid4().hex[:6]}")
args = ap.parse_args()


def stop(*_):
    raise SystemExit(0)


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)

c = Consumer({
    "bootstrap.servers": os.environ.get("BOOTSTRAP", "kafka:9092"),
    "group.id": args.group,
    "client.id": "debug-peek",
    "auto.offset.reset": "latest",
})
c.subscribe([args.topic])
try:
    while True:
        m = c.poll(1.0)
        if m is None or m.error():
            continue
        print(f"[{m.partition()}:{m.offset()}] {m.value()[:200]!r}", flush=True)
finally:
    c.close()
