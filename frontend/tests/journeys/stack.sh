#!/usr/bin/env bash
# Prepares a fresh local database for the reader journeys: pg_trgm, migrations to head, and the seed books.
# Needs DATABASE_URL (postgresql+psycopg2://user:pass@127.0.0.1:5432/name) for a database that is empty or does not exist yet.
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL to a local throwaway database}"
case "$DATABASE_URL" in *@127.0.0.1:*|*@localhost:*) ;; *) echo "Refusing: not a local database" >&2; exit 1 ;; esac

here="$(cd "$(dirname "$0")" && pwd)"
backend="$here/../../../backend"
python="${JOURNEYS_PYTHON:-python}"
plain="${DATABASE_URL/+psycopg2/}"
name="${plain##*/}"
server="${plain%/*}/postgres"

psql "$server" -tc "SELECT 1 FROM pg_database WHERE datname = '$name'" | grep -q 1 || psql "$server" -c "CREATE DATABASE \"$name\""
psql "$plain" -c "CREATE EXTENSION IF NOT EXISTS pg_trgm"
cd "$backend"
key="$(head -c 32 /dev/urandom | base64 | tr -d "=+/\n")"
IS_DEV=true SECRET_KEY="$key" CATALOGUE_WORKER_ENABLED=false "$python" -m alembic upgrade head
IS_DEV=true SECRET_KEY="$key" CATALOGUE_WORKER_ENABLED=false "$python" "$here/seed.py"
