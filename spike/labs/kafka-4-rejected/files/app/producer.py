import json, os, time
from confluent_kafka import Producer
from confluent_kafka.admin import AdminClient, NewTopic

BOOTSTRAP = os.environ.get("BOOTSTRAP", "kafka:9092")
TOPIC = "orders"


def ensure_topic():
    admin = AdminClient({"bootstrap.servers": BOOTSTRAP})
    while True:
        try:
            md = admin.list_topics(timeout=5)
            if TOPIC in md.topics:
                return
            fs = admin.create_topics([NewTopic(TOPIC, num_partitions=1, replication_factor=1)])
            for f in fs.values():
                f.result()
            print(f"topic {TOPIC} created", flush=True)
            return
        except Exception as e:
            print(f"waiting for kafka: {e}", flush=True)
            time.sleep(2)


ensure_topic()
p = Producer({"bootstrap.servers": BOOTSTRAP, "client.id": "orders-producer"})
n = 0
while True:
    n += 1
    order = {"id": f"order-{n}", "amount": (n * 37) % 500 + 10, "ts": time.time()}
    p.produce(TOPIC, json.dumps(order).encode())
    p.poll(0)
    print(f"sent {order['id']} amount={order['amount']}", flush=True)
    time.sleep(1)
