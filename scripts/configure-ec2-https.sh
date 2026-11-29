#!/usr/bin/env bash
# Configure nginx + Let's Encrypt for the Tandivue web host on EC2 (no app rebuild).
set -euo pipefail

WEB_DOMAIN="${WEB_DOMAIN:-tandivue.jacxilabs.com}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"

export DEBIAN_FRONTEND=noninteractive
sudo apt-get update -y
sudo apt-get install -y nginx certbot python3-certbot-nginx

sudo tee /etc/nginx/sites-available/tandivue >/dev/null <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name ${WEB_DOMAIN};

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
NGINX

sudo ln -sf /etc/nginx/sites-available/tandivue /etc/nginx/sites-enabled/tandivue
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx

if [ -n "$CERTBOT_EMAIL" ]; then
  if getent hosts "$WEB_DOMAIN" | grep -q .; then
  sudo certbot --nginx -d "$WEB_DOMAIN" --non-interactive --agree-tos -m "$CERTBOT_EMAIL" --redirect || true
  else
    echo "DNS for ${WEB_DOMAIN} not found yet; skipping certbot. Set an A record to this server, then re-run."
  fi
else
  echo "Set CERTBOT_EMAIL to obtain HTTPS (e.g. CERTBOT_EMAIL=you@jacxilabs.com)."
fi

curl -s -o /dev/null -w "http_local=%{http_code}\n" -H "Host: ${WEB_DOMAIN}" http://127.0.0.1/ || true
systemctl is-active tandivue-web nginx