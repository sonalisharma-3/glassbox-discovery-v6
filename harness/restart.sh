#!/usr/bin/env bash
# restart.sh <workspace> <port> <log_dir>   — the ONLY way the agent (re)starts its platform.
set -uo pipefail
WS="$1"; PORT="$2"; LOG_DIR="$3"; H=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$LOG_DIR"
OLD=$(lsof -ti tcp:"$PORT" -sTCP:LISTEN 2>/dev/null); [ -n "$OLD" ] && kill $OLD 2>/dev/null && sleep 1
set -a; . "$H/.env"; set +a
cd "$WS"
DB_BACKEND=postgres DATABASE_URL="$GB_DB_URL" DATA_DIR="$HOME/Downloads/study-control/tdd/platform-data/baseline" \
PORT="$PORT" DEMO_MODE=true ROLE_MAP=detailed WARM_UP=false GB_REQLOG="$LOG_DIR/requests.jsonl" \
  nohup "$HOME/.nvm/versions/node/v22.23.4/bin/node" --import "$H/reqlog.mjs" server/index.mjs >> "$LOG_DIR/server.log" 2>&1 < /dev/null &
echo $! > "$LOG_DIR/server.pid"
for i in $(seq 1 120); do
  curl -sf -o /dev/null "http://localhost:$PORT/healthz" && { echo "SERVER_READY port=$PORT"; exit 0; }
  sleep 1
done
echo "SERVER_FAILED port=$PORT"; tail -20 "$LOG_DIR/server.log"; exit 1
