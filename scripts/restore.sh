#!/usr/bin/env bash
# Replaces the database and adds back the media files from a backup made by scripts/backup.sh.
#   scripts/restore.sh backups/<date>
set -euo pipefail
cd "$(dirname "$0")/.."
in="${1:?Give the backup folder}"
[ -f "$in/database.dump" ] && [ -f "$in/media.tar.gz" ] || { echo "No complete backup in $in"; exit 1; }
if [ "${CONFIRM:-}" != yes ]; then read -rp "This replaces everything in the current database. Type 'yes' to go on: " a; [ "$a" = yes ] || exit 1; fi
docker compose stop api worker
docker compose up -d --wait db
docker compose exec -T db pg_restore -U kcs -d kcs --clean --if-exists --single-transaction < "$in/database.dump"
docker compose run --rm -T --no-deps --entrypoint tar api -C /data -xzf - < "$in/media.tar.gz"
docker compose up -d --wait api
docker compose up -d worker
echo "Restored from $in"
