#!/usr/bin/env bash
#
# Deployt DZMaster nach https://dzmaster.wetterheidi.de
#
# - Baut den Web-Build mit base=/ (Subdomain-Root)
# - Schaltet die Flugzeugsuche im Browser ein, wenn die Weiterleitung zu
#   adsb.fi auf dem Server eingerichtet ist (scripts/setup-adsb-proxy.sh)
# - Legt beim ersten Lauf den nginx-Vhost an und holt das
#   Let's-Encrypt-Zertifikat (idempotent, wird danach übersprungen)
# - Synchronisiert dist/web nach /apps/dzmaster auf dem Server
#
# Aufruf: npm run deploy-hetzner   (oder direkt: bash scripts/deploy-hetzner.sh)

set -euo pipefail

SERVER="root@178.104.206.136"
DOMAIN="dzmaster.wetterheidi.de"
REMOTE_DIR="/apps/dzmaster"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

cd "$PROJECT_DIR"

# Flugzeugsuche im Browser nur einschalten, wenn die Weiterleitung auf dem Server eingerichtet ist
export VITE_ADSB_PROXY=""
if ssh "$SERVER" "grep -qs 'snippets/dzmaster-adsb.conf' /etc/nginx/sites-available/$DOMAIN"; then
    VITE_ADSB_PROXY="/adsb"
fi

echo "==> Baue Web-Build (base=/, Flugzeugsuche: ${VITE_ADSB_PROXY:-aus}) ..."
npx vite build --base=/

echo "==> Prüfe Server-Setup (nginx-Vhost + Zertifikat) ..."
ssh "$SERVER" bash -s -- "$DOMAIN" "$REMOTE_DIR" <<'REMOTE'
set -euo pipefail
DOMAIN="$1"
REMOTE_DIR="$2"

mkdir -p "$REMOTE_DIR"

if [ ! -f "/etc/nginx/sites-available/$DOMAIN" ]; then
    echo "    Lege nginx-Vhost für $DOMAIN an ..."
    cat > "/etc/nginx/sites-available/$DOMAIN" <<NGINX
server {
    listen 80;
    server_name $DOMAIN;

    root $REMOTE_DIR;
    index index.html;

    # DZMaster ist öffentlich (kein Pfoertner-Gate).

    location / {
        try_files \$uri \$uri/ =404;
    }

    # Versteckte Dateien/Ordner (.git, .env, ...) niemals ausliefern.
    # Ausnahme .well-known (Let's-Encrypt-Validierung).
    location ~ /\.(?!well-known) {
        deny all;
    }
}
NGINX
    ln -sf "../sites-available/$DOMAIN" "/etc/nginx/sites-enabled/$DOMAIN"
    nginx -t
    systemctl reload nginx

    echo "    Hole Let's-Encrypt-Zertifikat ..."
    certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect
else
    echo "    Vhost existiert bereits, Setup übersprungen."
fi
REMOTE

echo "==> Synchronisiere dist/web nach $SERVER:$REMOTE_DIR ..."
rsync -avz --delete --delete-excluded --exclude=.DS_Store --exclude=Thumbs.db \
    "$PROJECT_DIR/dist/web/" "$SERVER:$REMOTE_DIR/"

echo "==> Fertig: https://$DOMAIN"
