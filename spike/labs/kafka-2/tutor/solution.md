# Решение

1. Убедитесь, что продюсер работает: `docker compose logs producer` показывает `sent N orders`.
2. Посмотрите логи обработчика: `docker compose logs processor`. В них есть `partitions removed: ['orders[0]']`, а новых строк с заказами больше нет.
3. Посмотрите на группу:
   ```
   docker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka:9092 --describe --group orders-processor --members
   ```
   В группе два участника: `orders-processor-...` и `orders-audit-...`. Единственная партиция назначена аудиту.
4. Откройте `files/config/audit.ini`. Там `group.id = orders-processor`, а должно быть `group.id = orders-audit`: у аудита должна быть своя группа, чтобы он получал **все** сообщения независимо от обработчика.
5. Исправьте файл и перезапустите аудит:
   ```
   docker compose restart audit
   ```
6. После ребалансировки партиция `orders[0]` возвращается к `processor`, и новые заказы снова появляются в `/data/processed.log`.

Другие способы тоже подходят, например увеличить число партиций. Но тогда аудит будет видеть только часть заказов, так что правильное решение здесь — отдельная группа.
