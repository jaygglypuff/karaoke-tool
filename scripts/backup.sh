#!/usr/bin/env bash
# Saves the database and the media files of a docker compose installation.
#   scripts/backup.sh [folder]        default: backups/<date>
# APP_SECRET is not included. Keep it somewhere else: without it, stored keys and cloud connections cannot be read.
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-backups/$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$out"; chmod 700 "$out"
docker compose exec -T db pg_dump -U kcs -Fc kcs > "$out/database.dump.part" && mv "$out/database.dump.part" "$out/database.dump"
# The database comes first, so every file it names is in the archive. Files still being written are left for the next backup.
docker compose exec -T api tar -C /data --warning=no-file-changed -czf - . > "$out/media.tar.gz.part" || [ $? -eq 1 ]
mv "$out/media.tar.gz.part" "$out/media.tar.gz"
docker compose exec -T db pg_restore --list < "$out/database.dump" > /dev/null && gzip -t "$out/media.tar.gz"
echo "Saved and checked: $out"
