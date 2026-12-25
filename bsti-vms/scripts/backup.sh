#!/bin/sh
# Saves the database and uploaded files, then removes backups older than KEEP_DAYS.
set -eu
umask 077
stamp=$(date +%Y%m%d-%H%M%S)
mkdir -p "$BACKUP_DIR"
work="$BACKUP_DIR/.partial"
rm -rf "$work"
mkdir "$work"
pg_dump --format=custom --no-owner --file="$work/database.dump" "$DATABASE_URL"
tar -czf "$work/files.tar.gz" -C "$FILES_DIR" .
# Renamed only once complete, so a dated folder is always a whole backup.
mv "$work" "$BACKUP_DIR/$stamp"
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime "+${KEEP_DAYS:-14}" -exec rm -rf {} +
echo "Backup saved: $stamp"
