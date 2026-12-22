#!/bin/sh
set -eu

MTX_PID=""
NODE_PID=""

cleanup() {
  echo "[entrypoint] Shutting down..."
  if [ -n "$NODE_PID" ] && kill -0 "$NODE_PID" 2>/dev/null; then
    kill -TERM "$NODE_PID" 2>/dev/null || true
    wait "$NODE_PID" 2>/dev/null || true
  fi
  if [ -n "$MTX_PID" ] && kill -0 "$MTX_PID" 2>/dev/null; then
    kill -TERM "$MTX_PID" 2>/dev/null || true
    wait "$MTX_PID" 2>/dev/null || true
  fi
  exit 0
}

trap cleanup TERM INT

echo "[entrypoint] Starting MediaMTX..."
/usr/local/bin/mediamtx /app/mediamtx.yml &
MTX_PID=$!

i=0
while [ "$i" -lt 20 ]; do
  if curl -sf http://127.0.0.1:9997/v3/paths/list >/dev/null 2>&1; then
    echo "[entrypoint] MediaMTX API is ready."
    break
  fi
  if ! kill -0 "$MTX_PID" 2>/dev/null; then
    echo "[entrypoint] ERROR: MediaMTX exited prematurely."
    exit 1
  fi
  i=$((i + 1))
  sleep 0.5
done

echo "[entrypoint] Starting live ingest server..."
node /app/server.js &
NODE_PID=$!

wait "$NODE_PID"
STATUS=$?
cleanup
exit "$STATUS"
