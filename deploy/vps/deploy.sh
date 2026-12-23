#!/bin/bash
# Builds the website and (re)starts the containers on the VPS with Podman.
# Run as root from anywhere. See README.md in this directory.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"

if [ ! -f "$here/.env" ]; then
  echo "missing $here/.env (copy .env.example and fill it in)" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
. "$here/.env"
set +a

: "${SITE_HOST:?SITE_HOST missing in .env}"
: "${PUBLIC_IPV4:?PUBLIC_IPV4 missing in .env}"
: "${SPF_INCLUDE:?SPF_INCLUDE missing in .env}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD missing in .env}"
if [ "$SPF_INCLUDE" = "$SITE_HOST" ]; then
  echo "SPF_INCLUDE must not equal SITE_HOST ($SITE_HOST): its SPF would include itself" >&2
  exit 1
fi
if [ "$SITE_HOST" != "imap.li" ]; then
  echo "note: the Nginx vhosts in nginx/ are written for imap.li; SITE_HOST is $SITE_HOST" >&2
fi

webroot="${WEBROOT:-/home/nginx/domains/$SITE_HOST/public}"

if ! command -v podman-compose >/dev/null 2>&1; then
  echo "podman-compose is not installed" >&2
  exit 1
fi

# The server container needs the certificate to start (STARTTLS).
if [ ! -f "$here/tls/fullchain.pem" ] || [ ! -f "$here/tls/key.pem" ]; then
  echo "==> no certificate in $here/tls yet, syncing it from Nginx"
  bash "$here/sync-tls.sh"
fi

echo "==> building the website (host Node $(node --version))"
cd "$repo/web"
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi
npm run build

echo "==> installing the website into $webroot"
if ! command -v rsync >/dev/null 2>&1; then
  echo "rsync is not installed (dnf install -y rsync)" >&2
  exit 1
fi
install -d -m 2755 -o nginx -g nginx "$webroot"
# Keep Centmin Mod's default error pages and maintenance files in the webroot.
rsync -a --delete \
  --exclude '40*.html' --exclude '50*.html' --exclude '503.jpg' --exclude 'maintenance.html' \
  "$repo/web/dist/" "$webroot/"
chown -R nginx:nginx "$webroot"

echo "==> building the images with Podman"
cd "$here"
podman-compose -f compose.yml build

# podman-compose ignores stop_grace_period: Podman gives a container 10 seconds
# to stop, while the server finishes the emails it is sending (30s outbox, 10s
# SMTP). Stop and remove the old server container with -t 60 after the build,
# so the recreate does not cut off a mail that is on its way out.
echo "==> stopping the old server container gracefully"
podman stop -t 60 nostrmail-server >/dev/null 2>&1 || true
podman rm nostrmail-server >/dev/null 2>&1 || true

echo "==> starting the containers with Podman"
podman-compose -f compose.yml up -d

echo
echo "==> status"
podman-compose -f compose.yml ps

cat <<EOF

Done. Check:
  curl -fsS https://$SITE_HOST/healthz
  curl -fsS https://$SITE_HOST/ | head
  ss -lntp | grep -E '(:25 |:3100 )'
  podman logs --tail 50 nostrmail-server
EOF
