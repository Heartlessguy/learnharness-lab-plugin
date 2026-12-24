import configparser
import json
import os
import random
import signal
import sys
import time

from confluent_kafka import Consumer, KafkaError, KafkaException, Producer
from confluent_kafka.admin import AdminClient, NewTopic


def load(path):
    cp = configparser.ConfigParser()
    cp.optionxform = str
    if not cp.read(path):
        sys.exit(f"config not found: {path}")
    return dict(cp["kafka"]), dict(cp["app"])


def ensure_topic(bootstrap, topic):
    admin = AdminClient({"bootstrap.servers": bootstrap})
    while True:
        try:
            md = admin.list_topics(timeout=5)
            if topic in md.topics and md.topics[topic].error is None:
                return
            fs = admin.create_topics([NewTopic(topic, num_partitions=1, replication_factor=1)])
            for _, f in fs.items():
                try:
                    f.result()
                    print(f"topic {topic} created", flush=True)
                except KafkaException as e:
                    if e.args[0].code() != KafkaError.TOPIC_ALREADY_EXISTS:
                        raise
        except Exception as e:  # broker not ready yet
            print(f"waiting for broker: {e}", flush=True)
            time.sleep(2)


ITEMS = ["coffee", "tea", "croissant", "bagel", "juice", "muffin", "sandwich"]


def run_producer(kconf, app):
    p = Producer(kconf)
    interval = float(app.get("interval", "1"))
    n = 0
    while True:
        n += 1
        msg = {
            "id": f"order-{int(time.time() * 1000)}",
            "item": random.choice(ITEMS),
            "qty": random.randint(1, 5),
        }
        p.produce(app["topic"], json.dumps(msg).encode())
        p.poll(0)
        if n % 10 == 0:
            print(f"sent {n} orders, last={msg['id']}", flush=True)
        time.sleep(interval)


def run_consumer(kconf, app, role):
    running = True

    def stop(*_):
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    def on_assign(c, parts):
        print(f"partitions added: {[f'{p.topic}[{p.partition}]' for p in parts]}", flush=True)

    def on_revoke(c, parts):
        print(f"partitions removed: {[f'{p.topic}[{p.partition}]' for p in parts]}", flush=True)

    c = Consumer(kconf)
    c.subscribe([app["topic"]], on_assign=on_assign, on_revoke=on_revoke)
    print(f"{role} started, group={kconf.get('group.id')}", flush=True)

    out = app["output"]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    count, last_report = 0, time.time()
    with open(out, "a") as f:
        while running:
            m = c.poll(1.0)
            if time.time() - last_report >= 30:
                print(f"{role}: {count} messages in the last 30s", flush=True)
                count, last_report = 0, time.time()
            if m is None:
                continue
            if m.error():
                print(f"error: {m.error()}", flush=True)
                continue
            try:
                data = json.loads(m.value())
            except Exception:
                data = {"id": repr(m.value())}
            line = (
                f"{time.strftime('%H:%M:%S')} {role} {data.get('id')} "
                f"item={data.get('item')} partition={m.partition()} offset={m.offset()}"
            )
            f.write(line + "\n")
            f.flush()
            print(line, flush=True)
            count += 1
    c.close()
    print(f"{role} stopped", flush=True)


def main():
    role, path = sys.argv[1], sys.argv[2]
    kconf, app = load(path)
    ensure_topic(kconf["bootstrap.servers"], app["topic"])
    if role == "producer":
        run_producer(kconf, app)
    else:
        run_consumer(kconf, app, role)


if __name__ == "__main__":
    main()
