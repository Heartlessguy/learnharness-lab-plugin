# Решение

1. Найдите закономерность. В `docker compose logs -f client` видно, что 502 получают только запросы `POST /api/login` для anna и sergey. Каталог и вход остальных пользователей работают.
2. Посмотрите лог nginx: `docker compose logs web`. Там есть строка
   `upstream sent too big header while reading response header from upstream`.
3. Убедитесь, что бэкенд сам отвечает 200. Для этого сделайте запрос в обход nginx, например из контейнера client:
   `python -c "import urllib.request,json;r=urllib.request.urlopen(urllib.request.Request('http://api1:8000/api/login',data=b'{\"user\":\"anna\"}',method='POST'));print(r.status,len(str(r.headers)))"`
   Заголовки ответа весят десятки килобайт (это большие cookie сессии).
4. Увеличьте буферы для заголовков ответа апстрима в `files/nginx/conf.d/default.conf`, в блоке `location /api/`:

       proxy_buffer_size 64k;
       proxy_buffers 8 64k;
       proxy_busy_buffers_size 128k;

5. Проверьте конфиг и перечитайте его: `docker compose exec web sh -c "nginx -t && nginx -s reload"`.

Другие корректные варианты: уменьшить размер сессии на стороне приложения (хранить права на сервере, а не в cookie). Учебная задача решается на стороне nginx.
