#!/usr/bin/env bash
# Build /tmp/tandivue-deploy.tgz for EC2 (run from repo root).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-/tmp/tandivue-deploy.tgz}"
cd "$ROOT"

tar czf "$OUT" \
  --exclude='./.git' \
  --exclude='./node_modules' \
  --exclude='./web/node_modules' \
  --exclude='./web/.next' \
  --exclude='./dist' \
  --exclude='./windows/bin' \
  --exclude='./windows/obj' \
  --exclude='./.dotnet' \
  --exclude='./.agents' \
  --exclude='./.codex' \
  --exclude='./.impeccable' \
  --exclude='./.npm-cache' \
  --exclude='**/*.tgz' \
  .

echo "Packed $OUT ($(du -h "$OUT" | cut -f1))"