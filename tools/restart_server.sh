#!/usr/bin/env bash
# 重启大富翁服务（开发用）
source ~/data/.venv/bin/activate
unset http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY
cd "$(dirname "$0")/.." || exit 1

PIDFILE=/tmp/opencode/monopoly_uvicorn.pid
if [ -f "$PIDFILE" ]; then
    kill "$(cat "$PIDFILE")" 2>/dev/null
    sleep 1
fi
nohup uvicorn server.main:app --host 127.0.0.1 --port 8765 > /tmp/opencode/monopoly_server.log 2>&1 &
echo $! > "$PIDFILE"
sleep 2
CODE=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8765/)
echo "server pid $(cat "$PIDFILE"), http root: $CODE"
