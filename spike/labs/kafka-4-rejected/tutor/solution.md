# Решение

1. Посмотреть участников группы:
   ```
   docker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh \
     --bootstrap-server localhost:9092 --describe --group order-processor --members --verbose
   ```
   Партиция `orders-0` назначена клиенту `debug-peek`, а не `orders-consumer`.
2. По HOST найти контейнер (`tools`), зайти в него и найти процесс: `ps aux | grep peek`.
3. Остановить лишний процесс: `pkill -f peek.py` (или перезапустить контейнер `tools`).
4. Через несколько секунд группа перебалансируется, consumer пишет `assigned: [('orders', 0)]` и снова получает заказы.

На будущее: отладочным инструментам давайте собственный `group.id` (у `peek.py` по умолчанию случайная группа) — тогда они получают копию всех сообщений и не отнимают партиции у рабочих сервисов.

Сообщения, которые успел прочитать и закоммитить `peek.py`, рабочий consumer уже не увидит. Чтобы их переобработать, можно остановить consumer и сдвинуть оффсеты группы назад через `kafka-consumer-groups.sh --reset-offsets`.
