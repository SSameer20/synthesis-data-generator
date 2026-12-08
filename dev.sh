#!/bin/bash
# Runs the server (port 4000) and client (port 3000) together. Ctrl+C stops both.
cd "$(dirname "$0")" || exit 1

for port in 3000 4000; do
  if lsof -tiTCP:$port -sTCP:LISTEN >/dev/null; then
    echo "Port $port is already in use. Stop that process first."
    exit 1
  fi
done

for dir in server client; do
  [ -d "$dir/node_modules" ] || npm install --prefix "$dir" || exit 1
done

# Stop the whole process group, so no child of npm is left running.
trap 'trap - INT TERM EXIT; kill 0' INT TERM EXIT

PORT=4000 npm run dev --prefix server &
server=$!
PORT=3000 API_URL=http://localhost:4000 npm run dev --prefix client &
client=$!

# If either one exits, stop the other. (macOS bash 3.2 has no "wait -n".)
while kill -0 $server 2>/dev/null && kill -0 $client 2>/dev/null; do sleep 1; done
