#!/usr/bin/env bash
# Root-only archive of host config, TLS material, and optional SQLite state. Keeps the newest 7 archives.
set -euo pipefail

stamp=$(date +%Y%m%d%H%M%S)
dest="/var/backups/tandivue-config-${stamp}.tgz"
mkdir -p /var/backups
tar czf "$dest" -C / etc/tandivue etc/letsencrypt
chmod 600 "$dest"
ls -1t /var/backups/tandivue-config-*.tgz 2>/dev/null | tail -n +8 | xargs -r rm -f
echo "Wrote $dest"

DB_PATH="${DB_PATH:-/var/lib/tandivue/tandivue.db}"
if [ -f "$DB_PATH" ]; then
  db_snap="/var/backups/tandivue-data-${stamp}.db"
  node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec(\"VACUUM INTO '\" + process.argv[2].replace(/'/g,\"''\") + \"'\");db.close();" "$DB_PATH" "$db_snap"
  gzip -f "$db_snap"
  chmod 600 "${db_snap}.gz"
  ls -1t /var/backups/tandivue-data-*.db.gz 2>/dev/null | tail -n +8 | xargs -r rm -f
  echo "Wrote ${db_snap}.gz"
fi
