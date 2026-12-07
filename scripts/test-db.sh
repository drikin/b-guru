#!/usr/bin/env bash
# Run the whole vitest suite, DB tests included, against a throwaway Postgres in Docker
# (the same databases as the CI job db-tests). Never touches the production DB.
# Usage: scripts/test-db.sh [vitest args…]
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="bguru-test-pg-$$"
PORT="${BGURU_TEST_PG_PORT:-55433}"
DBS="shogi minigame timeline beagleai dm watch clubvis emoji muted offkai reactor"
docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=test-only -p "127.0.0.1:$PORT:5432" postgres:16-alpine >/dev/null
trap 'docker stop "$NAME" >/dev/null 2>&1 || true' EXIT
for _ in $(seq 1 30); do docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 1
for d in $DBS; do docker exec "$NAME" psql -U postgres -qc "CREATE DATABASE $d"; done
U="postgres://postgres:test-only@127.0.0.1:$PORT"
SHOGI_TEST_DATABASE_URL=$U/shogi MINIGAME_TEST_DATABASE_URL=$U/minigame TIMELINE_TEST_DATABASE_URL=$U/timeline \
BEAGLE_AI_TEST_DATABASE_URL=$U/beagleai DM_TEST_DATABASE_URL=$U/dm WATCH_TEST_DATABASE_URL=$U/watch \
CLUB_VIS_TEST_DATABASE_URL=$U/clubvis EMOJI_TEST_DATABASE_URL=$U/emoji MUTED_TEST_DATABASE_URL=$U/muted \
OFFKAI_TEST_DATABASE_URL=$U/offkai REACTOR_TEST_DATABASE_URL=$U/reactor \
  npx vitest run --no-file-parallelism --exclude '.claude/**' "$@"
