#!/usr/bin/env bash
#
# Richtet auf dem Hetzner-Server die Weiterleitung der Flugzeugsuche zu adsb.fi ein, damit sie
# auch in der Web-Version von DZMaster funktioniert (Hintergrund: scripts/adsb-proxy/*.conf).
#
# Vorher mit adsb.fi klären, ob die Nutzung über einen gemeinsamen Server in Ordnung ist
# (Nutzungsbedingungen: persönlich, nicht kommerziell).
#
# - Kopiert die zwei nginx-Dateien und bindet sie in den Vhost von DZMaster ein (idempotent)
# - Prüft die Konfiguration vor dem Neuladen und stellt bei einem Fehler den alten Stand her
#
# Aufruf:      bash scripts/setup-adsb-proxy.sh
# Rückgängig:  bash scripts/setup-adsb-proxy.sh --remove
# Danach jeweils: npm run deploy-hetzner

set -euo pipefail

SERVER="root@178.104.206.136"
DOMAIN="dzmaster.wetterheidi.de"
SOURCE_DIR="$(cd "$(dirname "$0")" && pwd)/adsb-proxy"

MODE="${1:-install}"
case "$MODE" in
    install|--remove) ;;
    *) echo "Unbekannte Option: $MODE" >&2; exit 1 ;;
esac

UPLOAD=""
if [ "$MODE" = "install" ]; then
    UPLOAD="$(ssh "$SERVER" mktemp -d)"
    scp -q "$SOURCE_DIR/adsb-proxy.conf" "$SOURCE_DIR/dzmaster-adsb.conf" "$SERVER:$UPLOAD/"
fi

ssh "$SERVER" bash -s -- "$MODE" "$DOMAIN" "$UPLOAD" <<'REMOTE'
set -euo pipefail
MODE="$1"
DOMAIN="$2"
UPLOAD="${3:-}"
NGINX="${NGINX_DIR:-/etc/nginx}"
VHOST="$NGINX/sites-available/$DOMAIN"
HTTP_CONF="$NGINX/conf.d/adsb-proxy.conf"
SNIPPET="$NGINX/snippets/dzmaster-adsb.conf"
INCLUDE="    include snippets/dzmaster-adsb.conf;"

[ -f "$VHOST" ] || { echo "Vhost $VHOST fehlt." >&2; exit 1; }

BACKUP="$(mktemp -d)"
for f in "$VHOST" "$HTTP_CONF" "$SNIPPET"; do
    if [ -f "$f" ]; then cp -p "$f" "$BACKUP/$(basename "$f")"; fi
done
restore() {
    echo "Fehler, stelle den alten Stand wieder her." >&2
    for f in "$VHOST" "$HTTP_CONF" "$SNIPPET"; do
        if [ -f "$BACKUP/$(basename "$f")" ]; then cat "$BACKUP/$(basename "$f")" > "$f"; else rm -f "$f"; fi
    done
}
trap restore ERR

if [ "$MODE" = "install" ]; then
    mkdir -p /var/cache/nginx
    cp "$UPLOAD/adsb-proxy.conf" "$HTTP_CONF"
    cp "$UPLOAD/dzmaster-adsb.conf" "$SNIPPET"
    rm -r "$UPLOAD"
    if ! grep -qF "$INCLUDE" "$VHOST"; then
        # Nur in den ersten server-Block (HTTPS), nicht in die Umleitung von Port 80
        sed -i "0,/^    index index.html;/s||&\n\n$INCLUDE|" "$VHOST"
        grep -qF "$INCLUDE" "$VHOST"
    fi
else
    sed -i "\|^$INCLUDE\$|d" "$VHOST"
    rm -f "$HTTP_CONF" "$SNIPPET"
fi

nginx -t
systemctl reload nginx
trap - ERR
echo "Sicherung der vorherigen Dateien: $BACKUP"
REMOTE

if [ "$MODE" = "install" ]; then
    echo "==> Teste https://$DOMAIN/adsb/ ..."
    sleep 1
    curl -fsS -m 20 "https://$DOMAIN/adsb/v3/lat/48.35/lon/11.78/dist/15" | head -c 200
    echo
fi
echo "==> Fertig. Jetzt 'npm run deploy-hetzner' ausführen, damit die Web-Version davon weiß."
