CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

CREATE TABLE customers (
  id   int PRIMARY KEY,
  name text NOT NULL,
  city text
);

INSERT INTO customers
SELECT g, 'Клиент ' || g, (ARRAY['Москва','Казань','Пермь','Омск'])[1 + g % 4]
FROM generate_series(1, 20000) g;

CREATE TABLE orders (
  id          bigserial PRIMARY KEY,
  customer_id int NOT NULL REFERENCES customers(id),
  created_at  timestamptz NOT NULL,
  status      text NOT NULL,
  total       numeric(10,2) NOT NULL,
  comment     text
);

INSERT INTO orders (customer_id, created_at, status, total, comment)
SELECT 1 + (random() * 19999)::int,
       now() - random() * interval '730 days',
       (ARRAY['new','paid','shipped','delivered','cancelled'])[1 + (random() * 4)::int],
       round((random() * 10000)::numeric, 2),
       md5(g::text)
FROM generate_series(1, 1000000) g;

CREATE INDEX orders_customer_id_idx ON orders (customer_id);

VACUUM ANALYZE customers;
VACUUM ANALYZE orders;
