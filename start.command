#!/bin/bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_URL="http://localhost:3000"
DB_PORT="5434"
DB_SERVICE="postgres"
LOG_FILE="${TMPDIR:-/tmp}/amaru-motion-dev.log"

cd "$ROOT_DIR"

ensure_database() {
  if lsof -nP -iTCP:"$DB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Postgres is already running on port $DB_PORT"
    return 0
  fi

  if ! command -v docker >/dev/null 2>&1; then
    echo "Docker is required to start the local Postgres service."
    echo "Install Docker Desktop or start PostgreSQL manually on port $DB_PORT."
    exit 1
  fi

  echo "Starting Postgres..."
  docker compose up -d "$DB_SERVICE"

  for ((i = 0; i < 60; i++)); do
    if lsof -nP -iTCP:"$DB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
      echo "Postgres is ready on port $DB_PORT"
      return 0
    fi
    sleep 1
  done

  echo "Postgres did not start within 60 seconds."
  docker compose ps
  exit 1
}

ensure_database

if lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Amaru Motion is already running on $APP_URL"
  open "$APP_URL"
  exit 0
fi

echo "Starting Amaru Motion..."
echo "Logs: $LOG_FILE"

npm run dev -- --hostname 127.0.0.1 --port 3000 >"$LOG_FILE" 2>&1 &
SERVER_PID=$!

cleanup() {
  if kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
  fi
}

trap cleanup INT TERM

echo "Waiting for the server to come online..."

for ((i = 0; i < 120; i++)); do
  if curl -s "$APP_URL" >/dev/null 2>&1; then
    open "$APP_URL"
    echo "Opened $APP_URL"
    echo "Press Control-C in this window to stop the server."
    wait "$SERVER_PID"
    exit $?
  fi

  if ! kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    echo "The server stopped before it finished starting."
    echo "Last log output:"
    tail -n 40 "$LOG_FILE"
    exit 1
  fi

  sleep 1
done

echo "The server did not start within 120 seconds."
echo "Check the log at $LOG_FILE"
cleanup
exit 1
