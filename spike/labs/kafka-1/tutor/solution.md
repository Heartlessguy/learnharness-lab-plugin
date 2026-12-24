# Решение

1. Убедитесь, что processor застрял на одном сообщении:
   - `docker compose logs --tail 50 processor`: повторяется `cannot handle order ... retrying`;
   - в контейнере kafka: `/opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka:9092 --describe --group orders-processor`. CURRENT-OFFSET стоит на месте, LAG растёт.
2. Посмотрите на сообщение по этому offset:
   `/opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server kafka:9092 --topic orders --partition 0 --offset <CURRENT-OFFSET> --max-messages 1`
3. Пропустите его. Группа должна быть пустой, поэтому сначала остановите consumer:
   ```
   docker compose stop processor
   /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka:9092 \
     --group orders-processor --topic orders --reset-offsets --shift-by 1 --execute
   docker compose start processor
   ```
   Можно и `--to-offset <CURRENT-OFFSET+1>`.
4. Убедитесь, что LAG уменьшается до нуля, а в логах снова появляется `handled N orders`.

Другие правильные варианты: добавить `gift-card` в `PRICES` (`files/app/consumer.py`) и пересобрать processor (`docker compose up -d --build processor`) или изменить код так, чтобы необрабатываемые заказы логировались и пропускались (или отправлялись в отдельный DLQ-топик), а не перечитывались бесконечно. Это лучшее долгосрочное решение.
