#!/usr/bin/env bash
# Deploy from a developer machine: ./scripts/deploy-from-workstation.sh user@host [ssh_key_path]
set -euo pipefail

TARGET="${1:?Usage: deploy-from-workstation.sh user@host [identity_file]}"
KEY="${2:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TAR="/tmp/tandivue-deploy.tgz"

bash "$ROOT/scripts/pack-deploy-tarball.sh" "$TAR"

SCP=(scp -o StrictHostKeyChecking=accept-new)
SSH=(ssh -o StrictHostKeyChecking=accept-new)
[ -n "$KEY" ] && SCP+=(-i "$KEY") && SSH+=(-i "$KEY")

"${SCP[@]}" "$TAR" "${TARGET}:/tmp/tandivue-deploy.tgz"
"${SSH[@]}" "$TARGET" bash -s <<'REMOTE'
set -euo pipefail
if [ -x /opt/tandivue/scripts/deploy-ec2-remote.sh ]; then
  sudo bash /opt/tandivue/scripts/deploy-ec2-remote.sh
else
  sudo mkdir -p /opt/tandivue
  sudo tar xzf /tmp/tandivue-deploy.tgz -C /opt/tandivue
  sudo chown -R ubuntu:ubuntu /opt/tandivue
  sudo bash /opt/tandivue/scripts/deploy-ec2-remote.sh
fi
sudo bash /opt/tandivue/scripts/install-ec2-monitoring.sh /opt/tandivue
sudo bash /opt/tandivue/scripts/configure-ec2-gateway.sh
REMOTE

echo "Deploy complete. Run smoke from laptop:"
echo "  WEB_DOMAIN=... STREAM_DOMAIN=... bash scripts/smoke-production.sh"