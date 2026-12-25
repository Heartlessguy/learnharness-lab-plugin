import html
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import psycopg

DSN = os.environ["DATABASE_URL"]

ORDERS_SQL = """
SELECT id, created_at, status, total
FROM orders
WHERE customer_id = %s
ORDER BY created_at DESC
LIMIT 20
"""


def load_customer(cid):
    with psycopg.connect(DSN) as conn:
        cust = conn.execute("SELECT id, name, city FROM customers WHERE id = %s", (cid,)).fetchone()
        t0 = time.perf_counter()
        rows = conn.execute(ORDERS_SQL, (cid,)).fetchall()
        ms = (time.perf_counter() - t0) * 1000
    return cust, rows, ms


INDEX_PAGE = """<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Магазин</title>
<style>body{font-family:sans-serif;margin:2em}</style></head><body>
<h1>Магазин: кабинет менеджера</h1>
<form action="/customer"><label>Номер клиента (1–20000): <input name="id" value="42"></label>
<button>Показать заказы</button></form></body></html>"""


class Handler(BaseHTTPRequestHandler):
    def send(self, code, body, ctype="text/html; charset=utf-8"):
        data = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        try:
            if u.path == "/":
                return self.send(200, INDEX_PAGE)
            if u.path in ("/customer", "/api/orders"):
                cid = int(q.get("id", ["42"])[0])
                cust, rows, ms = load_customer(cid)
                if u.path == "/api/orders":
                    return self.send(200, json.dumps({"customer": cid, "orders": len(rows), "query_ms": round(ms, 1)}), "application/json")
                name = html.escape(cust[1]) if cust else "неизвестен"
                trs = "".join(
                    f"<tr><td>{r[0]}</td><td>{r[1]:%Y-%m-%d %H:%M}</td><td>{html.escape(r[2])}</td><td>{r[3]}</td></tr>"
                    for r in rows
                )
                body = (
                    f"<!doctype html><html lang='ru'><head><meta charset='utf-8'><title>Клиент {cid}</title></head>"
                    f"<body style='font-family:sans-serif;margin:2em'><p><a href='/'>&larr; назад</a></p>"
                    f"<h1>Заказы клиента {cid}: {name}</h1>"
                    f"<p>Запрос заказов выполнен за <b>{ms:.1f} мс</b></p>"
                    f"<table border='1' cellpadding='4'><tr><th>№</th><th>Дата</th><th>Статус</th><th>Сумма</th></tr>{trs}</table>"
                    f"</body></html>"
                )
                return self.send(200, body)
            self.send(404, "not found", "text/plain")
        except Exception as e:  # noqa
            self.send(500, f"error: {e}", "text/plain; charset=utf-8")

    def log_message(self, fmt, *args):
        print("%s %s" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    print("listening on :8080")
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
