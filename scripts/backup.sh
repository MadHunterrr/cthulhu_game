#!/bin/sh
# Backs up the game: the database (pg_dump) and the uploaded images, into a new folder
# <target>/<date-time>/ with database.dump and uploads.tar.gz. Keeps the newest KEEP backups
# (default 14) and deletes older ones. Restoring: see docs/deployment.md.
#
#   scripts/backup.sh [target]              default target: ./backups
#   COMPOSE=1 scripts/backup.sh [target]    the game runs with docker compose (run it from the
#                                           project folder, beside docker-compose.yml)
#
# Without COMPOSE, the database settings and UPLOADS_DIR come from the environment, then from
# .env in the current folder, then the server's defaults. pg_dump must be on PATH (or in PG_DUMP).
set -eu

target=${1:-./backups}
keep=${KEEP:-14}

# A setting from .env, unless the environment has it (values may be quoted)
from_env_file() {
  name=$1
  eval "current=\${$name:-}"
  if [ -n "$current" ] || [ ! -f .env ]; then return 0; fi
  value=$(sed -n "s/^[[:space:]]*$name[[:space:]]*=[[:space:]]*//p" .env | tail -n 1 | tr -d '\r')
  value=${value%\"}; value=${value#\"}; value=${value%\'}; value=${value#\'}
  if [ -n "$value" ]; then eval "$name=\$value"; fi
}
for name in DB_HOST DB_PORT DB_NAME DB_USER DB_PASSWORD UPLOADS_DIR; do from_env_file "$name"; done
DB_NAME=${DB_NAME:-cthulhu_vtt}
DB_USER=${DB_USER:-postgres}

folder="$target/$(date +%Y-%m-%d_%H%M%S)"
mkdir -p "$folder"
echo "Backing up to $folder"

if [ "${COMPOSE:-}" = "1" ]; then
  docker compose exec -T db pg_dump -U "$DB_USER" -d "$DB_NAME" --format=custom > "$folder/database.dump"
  docker compose exec -T app tar -C /data -czf - uploads > "$folder/uploads.tar.gz"
else
  uploads=${UPLOADS_DIR:-./uploads}
  PGPASSWORD=${DB_PASSWORD:-} "${PG_DUMP:-pg_dump}" -h "${DB_HOST:-localhost}" -p "${DB_PORT:-5432}" \
    -U "$DB_USER" -d "$DB_NAME" --format=custom -f "$folder/database.dump"
  if [ -d "$uploads" ]; then
    tar -C "$(dirname "$uploads")" -czf - "$(basename "$uploads")" > "$folder/uploads.tar.gz"
  else
    echo "No uploads folder at $uploads: only the database is backed up"
  fi
fi

# A dump that is empty means pg_dump failed without saying so
if [ ! -s "$folder/database.dump" ]; then
  echo "The database dump is empty: backup failed" >&2
  exit 1
fi

# The newest $keep backups stay
ls -1d "$target"/????-??-??_?????? 2>/dev/null | sort -r | tail -n +"$((keep + 1))" | while read -r old; do
  rm -rf "$old"
  echo "Deleted old backup $old"
done

echo "Done: $(du -sh "$folder" | cut -f1)"
