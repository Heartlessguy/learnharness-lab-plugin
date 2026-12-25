import json
import os
import random
import signal
import time

from confluent_kafka import Producer

from common import ensure_topic, load

kafka, app = load(os.environ.get("CONFIG", "/config/producer.ini"))
topic = app.get("topic", "orders")
interval = float(app.get("interval", "0.5"))

ensure_topic(kafka["bootstrap.servers"], topic, int(app.get("partitions", "1")))
producer = Producer(kafka)

running = True


def stop(*_):
    global running
    running = False


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)


def mark_sent():
    tmp = "/data/last_sent.tmp"
    with open(tmp, "w") as f:
        f.write(str(time.time()))
    os.replace(tmp, "/data/last_sent")


def delivered(err, msg):
    if err is not None:
        print(f"delivery failed: {err}", flush=True)
    else:
        mark_sent()


items = ["book", "lamp", "mug", "chair", "phone", "kettle", "socks"]
n = 0
print(f"producer started, topic={topic}", flush=True)
while running:
    n += 1
    order = {"id": n, "item": random.choice(items), "qty": random.randint(1, 5), "ts": time.time()}
    producer.produce(topic, key=str(n), value=json.dumps(order), callback=delivered)
    producer.poll(0)
    if n % 20 == 0:
        print(f"sent {n} orders", flush=True)
    time.sleep(interval)

producer.flush(5)
