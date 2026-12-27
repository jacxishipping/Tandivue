#!/usr/bin/env bash
set -euo pipefail

if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 2G /swapfile 2>/dev/null || sudo dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi

export DEBIAN_FRONTEND=noninteractive
if ! sudo apt-get update -y; then
  echo "apt-get update failed; continuing if nginx, curl, and Node.js are already installed." >&2
fi
if ! command -v nginx >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
  sudo apt-get install -y nginx ca-certificates curl
fi

if ! command -v node >/dev/null 2>&1 || [ "$(node -p "process.versions.node.split('.')[0]")" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

node -v
npm -v

sudo mkdir -p /var/backups
if [ -d /opt/tandivue ]; then
  sudo tar czf "/var/backups/tandivue-$(date +%Y%m%d%H%M%S).tgz" -C /opt tandivue
  sudo ls -1t /var/backups/tandivue-*.tgz 2>/dev/null | tail -n +6 | xargs -r sudo rm -f
fi
sudo rm -rf /opt/tandivue
sudo mkdir -p /opt/tandivue
sudo rm -rf /opt/tandivue/staged
sudo mkdir -p /opt/tandivue
sudo cp -a /opt/tandivue-current/. /opt/tandivue/
sudo rm -rf /opt/tandivue-current
sudo chown -R ubuntu:ubuntu /opt/tandivue

cd /opt/tandivue
npm ci
npm --prefix web ci
if [ -f /etc/tandivue/web.env ]; then
  set -a
  # shellcheck disable=SC1091
  source /etc/tandivue/web.env
  set +a
fi
NODE_OPTIONS=--max-old-space-size=768 npm --prefix web run build

if [ ! -f /etc/tandivue/web.env ]; then
  sudo mkdir -p /etc/tandivue
  sudo cp /opt/tandivue/scripts/web.env.example /etc/tandivue/web.env
  sudo chmod 600 /etc/tandivue/web.env
fi

sudo tee /etc/systemd/system/tandivue-web.service >/dev/null <<'UNIT'
[Unit]
Description=Tandivue Next.js web
After=network.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/opt/tandivue/web
EnvironmentFile=-/etc/tandivue/web.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/npx next start -p 3000 -H 127.0.0.1
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UNIT

WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"

sudo mkdir -p /etc/nginx/snippets /etc/tandivue
sudo cp /opt/tandivue/scripts/nginx/tandivue-security-headers.conf /etc/nginx/snippets/tandivue-security-headers.conf
if [ -f /etc/tandivue/web.env ]; then
  set -a
  # shellcheck disable=SC1091
  source /etc/tandivue/web.env
  set +a
  if [ -n "${DASHBOARD_AUTH_USER:-}" ] && [ -n "${DASHBOARD_AUTH_PASSWORD:-}" ]; then
    hash=$(openssl passwd -apr1 "$DASHBOARD_AUTH_PASSWORD")
    printf '%s:%s\n' "$DASHBOARD_AUTH_USER" "$hash" | sudo tee /etc/tandivue/dashboard.htpasswd >/dev/null
    sudo chmod 640 /etc/tandivue/dashboard.htpasswd
    sudo chown root:www-data /etc/tandivue/dashboard.htpasswd
  fi
fi

sudo tee /etc/nginx/sites-available/tandivue >/dev/null <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name ${WEB_DOMAIN};

    include /etc/nginx/snippets/tandivue-security-headers.conf;

    location = /api/health {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location /s/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location /_next/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    location / {
        auth_basic "Tandivue dashboard";
        auth_basic_user_file /etc/tandivue/dashboard.htpasswd;
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Authorization \$http_authorization;
    }
}
NGINX

if ! command -v certbot >/dev/null 2>&1; then
  sudo apt-get install -y certbot python3-certbot-nginx || echo "certbot install skipped (apt unavailable)." >&2
fi

sudo ln -sf /etc/nginx/sites-available/tandivue /etc/nginx/sites-enabled/tandivue
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl daemon-reload
sudo systemctl enable tandivue-web
sudo systemctl restart tandivue-web nginx
sleep 3
if [ -d "/etc/letsencrypt/live/${WEB_DOMAIN}" ] || [ -n "${CERTBOT_EMAIL:-}" ]; then
  if [ -n "${CERTBOT_EMAIL:-}" ]; then
    sudo certbot --nginx -d "$WEB_DOMAIN" --non-interactive --agree-tos -m "$CERTBOT_EMAIL" --redirect || true
  else
    sudo certbot --nginx -d "$WEB_DOMAIN" --non-interactive --redirect || true
  fi
fi
curl -s -o /dev/null -w "local_http=%{http_code}\n" -H "Host: ${WEB_DOMAIN}" http://127.0.0.1/
curl -sf http://127.0.0.1:3000/api/health | head -c 240
echo
systemctl is-active tandivue-web nginx

WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
STREAM_DOMAIN="${STREAM_DOMAIN:-tandivue-edge.onrender.com}"
if [ "${MANAGED_GATEWAY:-1}" = "1" ] || [ "${MANAGED_GATEWAY:-}" = "true" ]; then
  sudo systemctl disable --now tandivue-gateway 2>/dev/null || true
  echo "Using managed edge gateway: ${STREAM_DOMAIN}"
else
  bash /opt/tandivue/scripts/configure-ec2-gateway.sh
  curl -sf http://127.0.0.1:8090/health | head -c 240
  echo
  curl -sf http://127.0.0.1:8090/ready | head -c 240
  echo
fi
if [ "${INSTALL_MONITORING:-}" = "1" ] || [ "${INSTALL_MONITORING:-}" = "true" ]; then
  sudo bash /opt/tandivue/scripts/install-ec2-monitoring.sh /opt/tandivue
fi