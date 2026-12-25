import configparser
import time

from confluent_kafka.admin import AdminClient, NewTopic


def load(path):
    cp = configparser.ConfigParser(interpolation=None)
    if not cp.read(path):
        raise SystemExit(f"config not found: {path}")
    kafka = dict(cp["kafka"])
    app = dict(cp["app"]) if cp.has_section("app") else {}
    return kafka, app


def ensure_topic(bootstrap, topic, partitions=1):
    admin = AdminClient({"bootstrap.servers": bootstrap})
    while True:
        try:
            md = admin.list_topics(timeout=5)
            t = md.topics.get(topic)
            if t is not None and t.error is None:
                return
            futures = admin.create_topics(
                [NewTopic(topic, num_partitions=partitions, replication_factor=1)]
            )
            for f in futures.values():
                try:
                    f.result()
                    print(f"topic '{topic}' created", flush=True)
                except Exception as e:  # noqa: BLE001
                    if "TOPIC_ALREADY_EXISTS" not in str(e):
                        print(f"create topic: {e}", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"waiting for kafka: {e}", flush=True)
        time.sleep(2)
