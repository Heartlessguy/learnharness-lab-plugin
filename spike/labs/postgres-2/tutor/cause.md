# Причина

В таблице `orders` больше нет индекса, который начинается с `customer_id`.

Миграция «объединила» индексы: создала составной индекс `orders_status_customer_idx ON orders (status, customer_id)`
и удалила старый `orders_customer_id_idx ON orders (customer_id)` — в расчёте на то, что новый индекс «тоже содержит customer_id».

Но B-tree индекс упорядочен по первой колонке (`status`). Запрос страницы фильтрует только по `customer_id`:

```sql
SELECT id, created_at, status, total FROM orders
WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 20;
```

Без условия на `status` PostgreSQL 16 не может спуститься по такому индексу к нужному клиенту. Он выбирает
последовательное чтение всей таблицы (`Seq Scan` / `Parallel Seq Scan`, ~1 млн строк, тысячи страниц) или полный
проход по составному индексу. Раньше хватало нескольких десятков страниц.

Как найти:
- `pg_stat_statements` или `pg_stat_user_tables` показывают рост `seq_scan` / `seq_tup_read` по `orders`;
- `EXPLAIN (ANALYZE, BUFFERS)` запроса показывает `Seq Scan on orders`, `Rows Removed by Filter: ~1000000` и большое число buffers;
- `\d orders` показывает, что индекса с `customer_id` на первом месте нет.
