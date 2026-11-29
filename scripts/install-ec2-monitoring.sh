#!/usr/bin/env bash
# Install 2-minute uptime cron, daily cert check, and optional Vector journal shipping.
set -euo pipefail

REPO="${1:-/opt/tandivue}"
sudo mkdir -p /etc/tandivue
if [ ! -f /etc/tandivue/alert.env ]; then
  sudo cp "$REPO/scripts/alert.env.example" /etc/tandivue/alert.env
  sudo chmod 600 /etc/tandivue/alert.env
  echo "Edit /etc/tandivue/alert.env (ALERT_WEBHOOK_URL for Slack/PagerDuty/generic HTTP)."
fi

sudo install -m 755 "$REPO/scripts/uptime-probe.sh" /usr/local/bin/tandivue-uptime-probe
sudo install -m 755 "$REPO/scripts/check-cert-expiry.sh" /usr/local/bin/tandivue-check-cert-expiry
sudo install -m 755 "$REPO/scripts/smoke-production.sh" /usr/local/bin/tandivue-smoke-production
sudo install -m 755 "$REPO/scripts/journal-to-slack.sh" /usr/local/bin/tandivue-journal-to-slack
sudo install -m 755 "$REPO/scripts/backup-tandivue-config.sh" /usr/local/bin/tandivue-backup-config

CRON_FILE=/etc/cron.d/tandivue-monitoring
sudo tee "$CRON_FILE" >/dev/null <<'CRON'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
*/2 * * * * root /usr/local/bin/tandivue-uptime-probe >>/var/log/tandivue-uptime.log 2>&1
*/2 * * * * root /usr/local/bin/tandivue-journal-to-slack >>/var/log/tandivue-journal.log 2>&1
15 6 * * * root /usr/local/bin/tandivue-check-cert-expiry >>/var/log/tandivue-cert.log 2>&1
45 6 * * * root /usr/local/bin/tandivue-backup-config >>/var/log/tandivue-backup.log 2>&1
CRON
sudo chmod 644 "$CRON_FILE"

if [ -f /etc/tandivue/siem.env ]; then
  sudo bash "$REPO/scripts/install-journal-siem.sh" "$REPO"
fi

echo "Monitoring installed: uptime, security-event Slack, cert check, config backup."
sudo /usr/local/bin/tandivue-uptime-probe && echo "Initial uptime probe: OK"
sudo /usr/local/bin/tandivue-journal-to-slack && echo "Journal cursor initialized."