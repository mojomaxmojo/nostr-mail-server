#!/bin/bash
# Installs the Nginx vhosts for imap.li and nostr.imap.li into Centmin Mod's
# conf.d. Backs up the current files first and restores them if "nginx -t"
# fails. Run as root.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
conf_d="${NGINX_CONF_D:-/usr/local/nginx/conf/conf.d}"

# Centmin Mod builds Nginx with --sbin-path=/usr/local/sbin/nginx, so the binary
# is not under /usr/local/nginx/sbin. NGINX_BIN overrides, else PATH, else the
# common locations.
nginx_bin="${NGINX_BIN:-}"
if [ -z "$nginx_bin" ]; then
  for candidate in "$(command -v nginx 2>/dev/null || true)" /usr/local/sbin/nginx /usr/local/nginx/sbin/nginx /usr/sbin/nginx; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      nginx_bin="$candidate"
      break
    fi
  done
fi
if [ -z "$nginx_bin" ] || [ ! -x "$nginx_bin" ]; then
  echo "nginx binary not found (set NGINX_BIN=/usr/local/sbin/nginx)" >&2
  exit 1
fi
echo "nginx binary: $nginx_bin"

files=(
  "imap.li.ssl.conf"
  "nostr.imap.li.ssl.conf"
)

backup_dir="/root/nostrmail-nginx-backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$backup_dir"
restore=0

for name in "${files[@]}"; do
  src="$here/nginx/$name"
  dest="$conf_d/$name"
  if [ ! -f "$src" ]; then
    echo "missing source file: $src" >&2
    exit 1
  fi
  if [ -f "$dest" ]; then
    cp -a "$dest" "$backup_dir/$name"
    echo "backup: $conf_d/$name -> $backup_dir/$name"
  fi
  install -m 644 "$src" "$dest"
  echo "installed: $dest"
done

if "$nginx_bin" -t; then
  "$nginx_bin" -s reload
  echo "nginx: reloaded"
  echo "previous vhosts (if any) are in $backup_dir"
else
  echo "nginx -t failed, restoring the previous vhosts from $backup_dir" >&2
  for name in "${files[@]}"; do
    dest="$conf_d/$name"
    if [ -f "$backup_dir/$name" ]; then
      cp -a "$backup_dir/$name" "$dest"
    else
      rm -f "$dest"
    fi
  done
  "$nginx_bin" -t || true
  exit 1
fi
