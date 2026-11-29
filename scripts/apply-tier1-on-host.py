#!/usr/bin/env python3
"""Apply Tier 1 secrets and nginx dashboard auth. Reads KEY=VALUE from /tmp/tier1.env."""
from pathlib import Path
import subprocess

INCOMING = Path("/tmp/tier1.env")

def load(path: Path) -> dict[str, str]:
    data: dict[str, str] = {}
    for line in path.read_text().splitlines():
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        data[key] = value
    return data

def upsert(path: Path, updates: dict[str, str]) -> None:
    lines = path.read_text().splitlines() if path.exists() else []
    seen: set[str] = set()
    out: list[str] = []
    for line in lines:
        if "=" in line and not line.startswith("#"):
            key = line.split("=", 1)[0]
            if key in updates:
                out.append(f"{key}={updates[key]}")
                seen.add(key)
                continue
        out.append(line)
    for key, value in updates.items():
        if key not in seen:
            out.append(f"{key}={value}")
    path.write_text("\n".join(out).rstrip() + "\n")
    path.chmod(0o600)

def patch_web_nginx() -> None:
    path = Path("/etc/nginx/sites-available/tandivue")
    text = path.read_text()
    if "auth_basic" in text:
        print("nginx dashboard auth already present")
        return
    old = """    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }"""
    new = """    include /etc/nginx/snippets/tandivue-security-headers.conf;

    location = /api/health {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /s/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /_next/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        auth_basic "Tandivue dashboard";
        auth_basic_user_file /etc/tandivue/dashboard.htpasswd;
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization $http_authorization;
    }"""
    if old not in text:
        raise SystemExit("web nginx location block did not match")
    path.write_text(text.replace(old, new, 1))
    print("nginx dashboard auth added")

def patch_streaming_nginx() -> None:
    path = Path("/etc/nginx/sites-available/tandivue-streaming")
    if not path.exists():
        return
    text = path.read_text()
    needle = "    include /etc/nginx/snippets/tandivue-security-headers.conf;\n"
    if needle.strip() in text:
        return
    updated = text.replace(
        "server_name streaming.jacxilabs.com;\n",
        "server_name streaming.jacxilabs.com;\n" + needle,
        1,
    )
    path.write_text(updated)
    print("streaming security headers added")

def main() -> None:
    incoming = load(INCOMING)
    required = ["PAIRING_SERVICE_KEY", "AGENT_REGISTRATION_SECRET", "GATEWAY_TENANT_ID", "DASHBOARD_AUTH_USER", "DASHBOARD_AUTH_PASSWORD"]
    missing = [key for key in required if not incoming.get(key)]
    if missing:
        raise SystemExit("missing " + ",".join(missing))
    upsert(Path("/etc/tandivue/gateway.env"), {
        "PAIRING_SERVICE_KEY": incoming["PAIRING_SERVICE_KEY"],
        "AGENT_REGISTRATION_SECRET": incoming["AGENT_REGISTRATION_SECRET"],
        "GATEWAY_TENANT_ID": incoming["GATEWAY_TENANT_ID"],
    })
    upsert(Path("/etc/tandivue/web.env"), {
        "DASHBOARD_AUTH_MODE": "basic",
        "DASHBOARD_AUTH_USER": incoming["DASHBOARD_AUTH_USER"],
        "DASHBOARD_AUTH_PASSWORD": incoming["DASHBOARD_AUTH_PASSWORD"],
        "PAIRING_SERVICE_KEY": incoming["PAIRING_SERVICE_KEY"],
        "PUBLIC_BRIDGE_URL": "https://streaming.jacxilabs.com",
        "WEB_ORIGIN": "https://tandivue.jacxilabs.com",
    })
    Path("/etc/nginx/snippets").mkdir(parents=True, exist_ok=True)
    snippet = Path("/tmp/tandivue-security-headers.conf").read_text()
    Path("/etc/nginx/snippets/tandivue-security-headers.conf").write_text(snippet)
    password = incoming["DASHBOARD_AUTH_PASSWORD"]
    user = incoming["DASHBOARD_AUTH_USER"]
    hashed = subprocess.check_output(["openssl", "passwd", "-apr1", password], text=True).strip()
    htpasswd = Path("/etc/tandivue/dashboard.htpasswd")
    htpasswd.write_text(f"{user}:{hashed}\n")
    htpasswd.chmod(0o644)
    patch_web_nginx()
    patch_streaming_nginx()
    INCOMING.unlink(missing_ok=True)
    print("tier1 files updated")

if __name__ == "__main__":
    main()
