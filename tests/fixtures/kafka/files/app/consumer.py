import json, pathlib
from kafka import KafkaConsumer

cfg = json.load(open("consumer.json"))
consumer = KafkaConsumer(cfg["topic"], group_id=cfg["group"], bootstrap_servers="kafka:9092",
                         auto_offset_reset="earliest", value_deserializer=lambda v: json.loads(v))
for message in consumer:
    print("received", message.value["order"])
    pathlib.Path("/tmp/last").write_text(str(message.value["order"]))
