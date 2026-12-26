#!/bin/sh
set -e

# Senjuku Nihongo Cloud Run Entrypoint
# Uses image-baked /app/data/senjuku.db directly by default; enables Litestream GCS replication if LITESTREAM_REPLICA_URL is set.
echo "=== Senjuku Nihongo Cloud Run Bootstrapping ==="

mkdir -p /app/data

if [ -n "$LITESTREAM_REPLICA_URL" ] && command -v litestream >/dev/null 2>&1; then
  echo "=> Checking GCS replica for SQLite restoration..."
  litestream restore -if-replica-exists -config /etc/litestream.yml /app/data/senjuku.db || echo "=> No existing replica found; using bundled /app/data/senjuku.db."
  echo "=> Starting Litestream replication alongside Node.js server..."
  exec litestream replicate -config /etc/litestream.yml -exec "node server.js"
else
  echo "=> Starting Node.js server with bundled SQLite database (/app/data/senjuku.db)..."
  exec node server.js
fi
