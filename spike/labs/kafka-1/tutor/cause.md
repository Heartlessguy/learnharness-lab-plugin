# Причина

В топик `orders` попало сообщение, которое processor не может обработать: заказ с товаром `gift-card`, которого нет в справочнике цен `PRICES`. Получается «ядовитое сообщение» (poison pill).

При ошибке processor не коммитит offset и делает `seek` обратно на это же сообщение, чтобы «не терять заказы». В итоге он бесконечно перечитывает одну запись. Committed offset группы `orders-processor` стоит на месте, а LAG растёт с каждым новым заказом.

Как это найти:
- `docker compose logs processor` повторяет строку `cannot handle order: KeyError: 'gift-card'; retrying`;
- `kafka-consumer-groups.sh --describe --group orders-processor` показывает, что CURRENT-OFFSET не меняется, а LOG-END-OFFSET и LAG растут;
- если прочитать запись по этому offset (`kafka-console-consumer.sh --partition 0 --offset N --max-messages 1`), будет виден проблемный заказ.

Перезапуск не помогает: группа продолжает читать с того же committed offset.
