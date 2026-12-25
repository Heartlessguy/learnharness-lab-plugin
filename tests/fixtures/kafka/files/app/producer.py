import json, time
from kafka import KafkaProducer

topic = json.load(open("producer.json"))["topic"]
producer = KafkaProducer(bootstrap_servers="kafka:9092", value_serializer=lambda v: json.dumps(v).encode())
n = 0
while True:
    n += 1
    producer.send(topic, {"order": n, "at": time.time()}).get(timeout=10)
    print("sent", n)
    time.sleep(1)
