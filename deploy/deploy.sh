#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
IP=${1:?usage: deploy.sh <ip>}
HOSTNAME=${SITE_HOST:-$IP.sslip.io}
KEY=$HOME/.ssh/sealwork.pem
SSH="ssh -i $KEY -o StrictHostKeyChecking=accept-new ec2-user@$IP"
for f in market/.env market/deployments.json; do [ -f "$f" ] || { echo "missing $f"; exit 1; }; done
pnpm --filter web build
rsync -az --delete -e "ssh -i $KEY" \
  --exclude node_modules --exclude .git --exclude 'contracts/out' --exclude 'contracts/cache' --exclude 'contracts/lib' \
  --exclude 'market/data' --exclude 'web/.astro' \
  ./ ec2-user@$IP:/opt/sealwork/
$SSH "mkdir -p /opt/sealwork/market/data && cd /opt/sealwork/deploy && SITE_HOST=$HOSTNAME docker compose up -d --build"
echo "https://$HOSTNAME"
