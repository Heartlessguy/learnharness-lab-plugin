# Решение

1. Возьмите запрос страницы и посмотрите план:
   ```sql
   EXPLAIN (ANALYZE, BUFFERS)
   SELECT id, created_at, status, total FROM orders
   WHERE customer_id = 42 ORDER BY created_at DESC LIMIT 20;
   ```
   В плане `Seq Scan on orders` с `Rows Removed by Filter` около миллиона — читается вся таблица.
2. `\d orders` — есть индекс `(status, customer_id)`, но нет индекса, начинающегося с `customer_id`.
   Колонка не на первом месте в B-tree индексе почти бесполезна для условия только по ней.
3. Создайте подходящий индекс (лучше составной, он сразу отдаёт строки в нужном порядке):
   ```sql
   CREATE INDEX CONCURRENTLY orders_customer_created_idx ON orders (customer_id, created_at);
   ```
   Подойдёт и просто `(customer_id)`.
4. Повторите `EXPLAIN (ANALYZE, BUFFERS)`: теперь `Index Scan` и десятки буферов вместо тысяч.
   Время на странице и в логе `loadgen` снова единицы миллисекунд.

Индекс `(status, customer_id)` можно оставить, если он нужен другим запросам с фильтром по статусу.
