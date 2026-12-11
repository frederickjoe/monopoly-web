FROM python:3.12-slim

WORKDIR /app

# 先装依赖，充分利用层缓存
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY server/ server/
COPY static/ static/

EXPOSE 8000

# 大富翁服务：全异步 + WebSocket，单进程即可（房间状态在内存中）
CMD ["uvicorn", "server.main:app", "--host", "0.0.0.0", "--port", "8000"]
