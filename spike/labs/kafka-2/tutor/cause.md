# Причина

В `files/config/audit.ini` сервис аудита настроен с `group.id = orders-processor`, то есть с той же группой, что и основной обработчик заказов (`processor`).

Оба потребителя входят в **одну consumer group**. Внутри группы каждая партиция читается только одним участником. У топика `orders` всего **одна партиция**, поэтому после ребалансировки она досталась `audit` (её member id, `orders-audit-...`, при сортировке идёт раньше, чем `orders-processor-...`), а `processor` остался без партиций и просто ждёт.

Продюсер работает нормально, сообщения попадают в топик, но читает их и сдвигает offset группы `audit`, а не `processor`. Сообщения пишутся в `/data/audit.log`, в `/data/processed.log` ничего не попадает.

Как это найти:
- в логах `processor` есть строка `partitions removed: ['orders[0]']`, после неё новых сообщений нет;
- в логе `audit` при старте видно `group=orders-processor`;
- в Kafka UI → Consumers у группы `orders-processor` два участника, партиция назначена только одному;
- `kafka-consumer-groups.sh --describe --group orders-processor --members` показывает у `processor` `#PARTITIONS 0`.
