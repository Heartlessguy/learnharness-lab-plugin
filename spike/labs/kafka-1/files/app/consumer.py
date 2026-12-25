import json
import os
import signal
import time

from confluent_kafka import Consumer, TopicPartition

from common import ensure_topic, load

kafka, app = load(os.environ.get("CONFIG", "/config/consumer.ini"))
topic = app.get("topic", "orders")
name = app.get("name", "consumer")
every = int(app.get("log_every", "10"))

ensure_topic(kafka["bootstrap.servers"], topic, int(app.get("partitions", "1")))

PRICES = {"book": 12, "lamp": 30, "mug": 7, "chair": 55, "phone": 300, "kettle": 25, "socks": 4}

running = True


def stop(*_):
    global running
    running = False


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)


def on_assign(c, parts):
    desc = ", ".join(f"{p.topic}[{p.partition}]" for p in parts) or "(none)"
    print(f"[{name}] partitions assigned: {desc}", flush=True)


def on_revoke(c, parts):
    desc = ", ".join(f"{p.topic}[{p.partition}]" for p in parts) or "(none)"
    print(f"[{name}] partitions revoked: {desc}", flush=True)


def mark_received():
    tmp = "/data/last_received.tmp"
    with open(tmp, "w") as f:
        f.write(str(time.time()))
    os.replace(tmp, "/data/last_received")


def handle(raw):
    order = json.loads(raw)
    qty = int(order["qty"])
    total = qty * PRICES[order["item"]]
    return order, total


consumer = Consumer(kafka)
consumer.subscribe([topic], on_assign=on_assign, on_revoke=on_revoke)
print(f"[{name}] started, topic={topic}", flush=True)

count = 0
revenue = 0
last_msg = time.time()
last_idle_log = 0.0
last_err_log = 0.0
while running:
    msg = consumer.poll(1.0)
    now = time.time()
    if msg is None:
        if now - last_msg > 15 and now - last_idle_log > 15:
            print(f"[{name}] no new orders for {int(now - last_msg)}s", flush=True)
            last_idle_log = now
        continue
    if msg.error():
        print(f"[{name}] error: {msg.error()}", flush=True)
        continue
    try:
        order, total = handle(msg.value())
    except Exception as e:  # noqa: BLE001
        if now - last_err_log > 15:
            print(f"[{name}] cannot handle order: {type(e).__name__}: {e}; retrying", flush=True)
            last_err_log = now
        consumer.seek(TopicPartition(msg.topic(), msg.partition(), msg.offset()))
        time.sleep(1)
        continue
    consumer.commit(message=msg, asynchronous=False)
    count += 1
    revenue += total
    last_msg = now
    mark_received()
    if count % every == 0:
        print(f"[{name}] handled {count} orders, revenue={revenue}, last id={order.get('id')}", flush=True)

consumer.close()
print(f"[{name}] stopped", flush=True)
