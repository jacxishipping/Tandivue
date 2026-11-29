#!/usr/bin/env bash
# Root-only archive of host config and TLS material. Keeps the newest 7 archives.
set -euo pipefail

stamp=$(date +%Y%m%d%H%M%S)
dest="/var/backups/tandivue-config-${stamp}.tgz"
mkdir -p /var/backups
tar czf "$dest" -C / etc/tandivue etc/letsencrypt
chmod 600 "$dest"
ls -1t /var/backups/tandivue-config-*.tgz 2>/dev/null | tail -n +8 | xargs -r rm -f
echo "Wrote $dest"
