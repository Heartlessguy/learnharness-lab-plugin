import configparser
import json
import sys
import time

from confluent_kafka import Producer


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "verify"
    cp = configparser.ConfigParser()
    cp.optionxform = str
    cp.read("/config/producer.ini")
    kconf = dict(cp["kafka"])
    topic = cp["app"]["topic"]
    marker = f"test-{int(time.time() * 1000)}"
    p = Producer(kconf)
    p.produce(topic, json.dumps({"id": marker, "item": "test", "qty": 1}).encode())
    left = p.flush(10)
    if left:
        print("could not deliver test order")
        sys.exit(2)
    print(f"sent {marker}")
    if mode == "send":
        return
    deadline = time.time() + 10
    while time.time() < deadline:
        try:
            with open("/data/processed.log") as f:
                if marker in f.read():
                    print(f"processed {marker}")
                    return
        except FileNotFoundError:
            pass
        time.sleep(0.5)
    print(f"{marker} was not processed within 10s")
    sys.exit(1)


if __name__ == "__main__":
    main()
