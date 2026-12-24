# Причина

В контейнере `tools` кто-то запустил отладочный скрипт `peek.py` («посмотреть, что летит в топик») и передал ему `--group order-processor` — то же имя группы, что у рабочего consumer.

Kafka считает оба процесса членами одной группы потребителей. В топике `orders` всего **одна партиция**, а внутри группы одну партицию может читать только один участник. После ребалансировки партиция 0 досталась `debug-peek` (участники сортируются по member id, `debug-peek-…` идёт раньше `orders-consumer-…`). Рабочий consumer остался в группе без партиций: в его логе видно `revoked: [('orders', 0)]` и затем `assigned: []`.

Сообщения при этом не теряются в брокере — их читает и коммитит отладочный скрипт, поэтому LAG группы выглядит нормальным, а producer продолжает успешно писать.

Как найти:
- `docker compose logs consumer` — `assigned: []`.
- `kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group order-processor --members` — два участника, партиция у CLIENT-ID `debug-peek` с HOST контейнера tools.
- Kafka UI → Consumers → order-processor.
- `ps aux` в контейнере `tools`.
