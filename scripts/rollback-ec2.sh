#!/usr/bin/env bash
# Restore the previous /opt/tandivue tree from /var/backups and restart services.
set -euo pipefail

BACKUP="${1:-}"
if [ -z "$BACKUP" ]; then
  BACKUP=$(ls -1t /var/backups/tandivue-*.tgz 2>/dev/null | sed -n '1p' || true)
fi
if [ -z "$BACKUP" ] || [ ! -f "$BACKUP" ]; then
  echo "No backup archive found. Pass a path: rollback-ec2.sh /var/backups/tandivue-YYYYMMDD.tgz" >&2
  exit 1
fi

echo "Restoring from $BACKUP"
sudo systemctl stop tandivue-web tandivue-gateway || true
sudo rm -rf /opt/tandivue
sudo mkdir -p /opt
sudo tar xzf "$BACKUP" -C /opt
sudo chown -R ubuntu:ubuntu /opt/tandivue
cd /opt/tandivue
sudo systemctl daemon-reload
sudo systemctl restart tandivue-gateway tandivue-web nginx
sleep 3
curl -sf "http://127.0.0.1:8090/health" | head -c 200
echo
curl -sf "http://127.0.0.1:3000/api/health" | head -c 200
echo
systemctl is-active tandivue-gateway tandivue-web nginx