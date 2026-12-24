import json, os, time
from confluent_kafka import Consumer

BOOTSTRAP = os.environ.get("BOOTSTRAP", "kafka:9092")
TOPIC = "orders"
GROUP = "order-processor"
LOG = "/tmp/received.log"


def on_assign(c, parts):
    print("assigned: " + str([(t.topic, t.partition) for t in parts]), flush=True)


def on_revoke(c, parts):
    print("revoked: " + str([(t.topic, t.partition) for t in parts]), flush=True)


c = Consumer({
    "bootstrap.servers": BOOTSTRAP,
    "group.id": GROUP,
    "client.id": "orders-consumer",
    "auto.offset.reset": "earliest",
    "topic.metadata.refresh.interval.ms": 5000,
})
c.subscribe([TOPIC], on_assign=on_assign, on_revoke=on_revoke)
print(f"consumer started, group={GROUP}", flush=True)

with open(LOG, "a", buffering=1) as log:
    while True:
        msg = c.poll(1.0)
        if msg is None:
            continue
        if msg.error():
            print(f"error: {msg.error()}", flush=True)
            continue
        try:
            order = json.loads(msg.value())
            oid = order.get("id")
        except Exception:
            oid = msg.value()
        print(f"received {oid} partition={msg.partition()} offset={msg.offset()}", flush=True)
        log.write(f"{oid}\n")
