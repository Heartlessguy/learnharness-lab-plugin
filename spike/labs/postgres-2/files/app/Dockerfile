FROM python:3.12-slim
RUN pip install --no-cache-dir "psycopg[binary]==3.2.3"
WORKDIR /app
COPY . /app
EXPOSE 8080
CMD ["python", "app.py"]
