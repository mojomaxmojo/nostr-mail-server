#!/bin/bash
# Copies the Nginx TLS certificate (fullchain + key, managed by Centmin Mod's
# acmetool) into deploy/vps/tls/ so the server container can read it for SMTP
# STARTTLS.
#
# Centmin Mod writes the Let's Encrypt files as <domain>-acme-ecc.cer (fullchain)
# and <domain>-acme-ecc.key; the <domain>.crt/<domain>.key next to them are the
# self-signed defaults and must not be used. Our vhosts in nginx/ point to the
# -acme-ecc files.
#
# The server image runs as uid 10001 and reads TLS_CERT_FILE=/tls/fullchain.pem
# and TLS_KEY_FILE=/tls/key.pem (see compose.yml). The files stay owned by
# 10001 with mode 600; the server re-reads them every hour, so a renewal
# applies without a restart. Run as root (e.g. from cron, see RUNBOOK.md).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

src_dir="${TLS_SRC_DIR:-/usr/local/nginx/conf/ssl/imap.li}"
src_crt="${TLS_SRC_CRT:-$src_dir/imap.li-acme-ecc.cer}"
src_key="${TLS_SRC_KEY:-$src_dir/imap.li-acme-ecc.key}"
uid="${TLS_UID:-10001}"

if [ ! -r "$src_crt" ]; then
  echo "sync-tls: certificate not found: $src_crt" >&2
  exit 1
fi
if [ ! -r "$src_key" ]; then
  echo "sync-tls: key not found: $src_key" >&2
  exit 1
fi

# The directory itself belongs to 10001 too: inside the container /tls is the
# bind-mounted directory and uid 10001 has to be able to traverse it.
install -d -o "$uid" -g "$uid" -m 700 "$here/tls"

tmp_crt="$here/tls/.fullchain.pem.tmp"
tmp_key="$here/tls/.key.pem.tmp"
install -o "$uid" -g "$uid" -m 600 "$src_crt" "$tmp_crt"
install -o "$uid" -g "$uid" -m 600 "$src_key" "$tmp_key"
mv -f "$tmp_crt" "$here/tls/fullchain.pem"
mv -f "$tmp_key" "$here/tls/key.pem"

echo "sync-tls: copied $src_crt and $src_key to $here/tls (uid $uid, mode 600)"
