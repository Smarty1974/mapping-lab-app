# Parte remota del deploy: eseguita sul server da deploy.sh (bash -s), dopo le variabili di configurazione.
# Non lanciarla a mano. Idempotente: si può ripetere senza danni.
set -euo pipefail

if [ "$(id -u)" = 0 ]; then SUDO=""; else SUDO="sudo"; fi
APP_USER="mappinglab"
UNIT="/etc/systemd/system/$SERVICE_NAME.service"
MARK="# gestito da mapping-lab deploy.sh"

say() { echo "   $*"; }

current_release() { readlink "$REMOTE_DIR/current" 2>/dev/null | xargs -r basename || true; }

health() {
  local i
  for i in $(seq 1 20); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$APP_PORT/health/ready" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  return 1
}

find_node() {
  local n=""
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1 || true
  for p in /usr/bin/node /usr/local/bin/node "$(command -v node 2>/dev/null || true)"; do
    if [ -n "$p" ] && [ -x "$p" ] && [ "$("$p" -p 'process.versions.node.split(".")[0]')" -ge 20 ]; then n="$p"; break; fi
  done
  echo "$n"
}

ensure_node() {
  local n
  n="$(find_node)"
  if [ -z "$n" ]; then
    say "Node.js 20+ non trovato: installo Node.js 22 (NodeSource)…"
    command -v apt-get >/dev/null || { echo "❌ apt-get non disponibile: installa Node.js 22 a mano"; exit 1; }
    $SUDO apt-get update -qq
    $SUDO apt-get install -y -qq ca-certificates curl gnupg >/dev/null
    $SUDO mkdir -p /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | $SUDO gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" | $SUDO tee /etc/apt/sources.list.d/nodesource.list >/dev/null
    $SUDO apt-get update -qq
    $SUDO apt-get install -y -qq nodejs >/dev/null
    n="$(find_node)"
    [ -n "$n" ] || { echo "❌ installazione di Node.js non riuscita"; exit 1; }
  fi
  NODE_BIN="$n"
  say "Node.js: $NODE_BIN ($("$NODE_BIN" -v))"
}

write_unit() {
  # Servizio con un utente dedicato senza privilegi; se Node è solo nella home di root (nvm), gira come root.
  local user="$APP_USER" note=""
  if ! id "$APP_USER" >/dev/null 2>&1; then
    $SUDO useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$APP_USER"
  fi
  if ! $SUDO -u "$APP_USER" test -x "$NODE_BIN" 2>/dev/null && ! su -s /bin/sh "$APP_USER" -c "test -x '$NODE_BIN'" 2>/dev/null; then
    user="root"
    note="# Node è in una cartella non leggibile da $APP_USER (es. nvm di root): il servizio gira come root."
    say "⚠️  $NODE_BIN non è accessibile all'utente $APP_USER: il servizio girerà come root (installa Node in /usr/bin per evitarlo)"
  fi
  $SUDO tee "$UNIT.new" >/dev/null <<UNITFILE
$MARK
$note
[Unit]
Description=Mapping Lab ($DOMAIN)
After=network.target

[Service]
Type=simple
User=$user
WorkingDirectory=$REMOTE_DIR/current
ExecStart=$NODE_BIN $REMOTE_DIR/current/server.cjs
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=$APP_PORT
Environment=CORS_ORIGIN=https://$DOMAIN
Environment=MAX_BODY_MB=$MAX_BODY_MB
Environment=MAX_EVIDENCE_ROWS=$MAX_EVIDENCE_ROWS
# Regole salvate dal laboratorio (YAML, scenari, dataset): fuori dalle release, restano tra un deploy e l'altro.
Environment=DATA_DIR=$REMOTE_DIR/data
EnvironmentFile=-$REMOTE_DIR/app.env
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
ReadOnlyPaths=$REMOTE_DIR
ReadWritePaths=$REMOTE_DIR/data
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UNITFILE
  if ! $SUDO cmp -s "$UNIT.new" "$UNIT" 2>/dev/null; then
    $SUDO mv "$UNIT.new" "$UNIT"
    $SUDO systemctl daemon-reload
    say "servizio $SERVICE_NAME configurato"
  else
    $SUDO rm -f "$UNIT.new"
  fi
  $SUDO systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
}

check_port() {
  # La porta deve essere libera, oppure già usata da questo servizio.
  local pid
  pid="$($SUDO ss -ltnpH "sport = :$APP_PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)"
  if [ -n "$pid" ]; then
    local mine
    mine="$($SUDO systemctl show -p MainPID --value "$SERVICE_NAME" 2>/dev/null || echo 0)"
    if [ "$pid" != "$mine" ]; then
      echo "❌ La porta $APP_PORT è già usata da un altro processo ($(ps -o comm= -p "$pid" 2>/dev/null || echo "pid $pid")): scegli un altro APP_PORT in deploy.env"
      exit 1
    fi
  fi
}

nginx_conf_path() {
  if [ -d /etc/nginx/sites-available ]; then echo "/etc/nginx/sites-available/$DOMAIN"; else echo "/etc/nginx/conf.d/$DOMAIN.conf"; fi
}

write_nginx() {
  command -v nginx >/dev/null || { say "⚠️  Nginx non installato: il servizio risponde solo su 127.0.0.1:$APP_PORT (apt-get install nginx, poi rilancia il deploy)"; return 0; }
  local conf; conf="$(nginx_conf_path)"
  local htpasswd="/etc/nginx/htpasswd-$DOMAIN"

  if [ -n "$AUTH_HASH" ]; then
    echo "$AUTH_HASH" | $SUDO tee "$htpasswd" >/dev/null
    $SUDO chmod 640 "$htpasswd"
    $SUDO chown root:"$(id -gn www-data 2>/dev/null || echo root)" "$htpasswd" 2>/dev/null || true
    say "password dell'accesso protetto aggiornata"
  fi

  if [ -f "$conf" ] && [ "$WANT_NGINX" != 1 ]; then
    if ! $SUDO grep -q "$MARK" "$conf"; then
      say "⚠️  $conf esiste e non è stato creato da questo script: lo lascio com'è (deve fare proxy verso 127.0.0.1:$APP_PORT)"
    fi
    # Configurazione già presente: si ricarica solo se è cambiata la password.
    if [ -n "$AUTH_HASH" ]; then $SUDO nginx -t -q && $SUDO systemctl reload nginx; fi
    return 0
  fi

  # Il dominio è già servito da un altro file di Nginx (es. un sito statico esistente)? Non si sovrascrive.
  local other
  other="$($SUDO grep -rlE "server_name[^;]*[[:space:]]$DOMAIN([[:space:];]|$)" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null \
    | while read -r f; do [ "$(readlink -f "$f")" = "$(readlink -f "$conf")" ] || echo "$f"; done | head -1 || true)"
  if [ -n "$other" ]; then
    echo "⚠️  $DOMAIN è già configurato in $other: non creo un secondo server Nginx (andrebbe in conflitto)."
    echo "   Per usare Mapping Lab su $DOMAIN, in quel file sostituisci il blocco location / con:"
    echo "       location / { proxy_pass http://127.0.0.1:$APP_PORT; proxy_set_header Host \$host; proxy_set_header X-Forwarded-Proto \$scheme; }"
    echo "   e imposta client_max_body_size $((MAX_BODY_MB + 5))m; poi: nginx -t && systemctl reload nginx"
    echo "   Il servizio intanto risponde su 127.0.0.1:$APP_PORT."
    return 0
  fi

  if [ -f "$conf" ] && ! $SUDO grep -q "$MARK" "$conf"; then
    $SUDO cp "$conf" "$conf.bak-$(date +%Y%m%d%H%M%S)"
    say "copia della configurazione precedente: $conf.bak-…"
  fi

  local auth=""
  if [ -n "$AUTH_USER" ]; then
    auth="        auth_basic \"Mapping Lab\";
        auth_basic_user_file $htpasswd;"
  fi

  $SUDO tee "$conf.new" >/dev/null <<NGINX
$MARK — rigenerata con: npm run deploy:server -- --nginx
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;

    # Dataset host e richieste di generazione: stesso limite del servizio (MAX_BODY_MB) più margine.
    client_max_body_size $((MAX_BODY_MB + 5))m;

    location /.well-known/acme-challenge/ { root /var/www/html; }

    # Health check senza password (monitoraggio e controllo del deploy).
    location /health {
        proxy_pass http://127.0.0.1:$APP_PORT;
        access_log off;
    }

    location / {
$auth
        proxy_pass http://127.0.0.1:$APP_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
        add_header X-Content-Type-Options nosniff always;
        add_header Referrer-Policy same-origin always;
    }
}
NGINX
  local had_old=0
  if [ -f "$conf" ]; then $SUDO cp "$conf" "$conf.prev"; had_old=1; fi
  $SUDO mv "$conf.new" "$conf"
  if [ -d /etc/nginx/sites-enabled ]; then $SUDO ln -sfn "$conf" "/etc/nginx/sites-enabled/$DOMAIN"; fi
  if ! $SUDO nginx -t -q 2>/tmp/nginx-test.log; then
    echo "❌ Configurazione Nginx non valida, ripristino la precedente:"; cat /tmp/nginx-test.log
    if [ "$had_old" = 1 ]; then $SUDO mv "$conf.prev" "$conf"; else $SUDO rm -f "$conf" "/etc/nginx/sites-enabled/$DOMAIN"; fi
    exit 1
  fi
  $SUDO rm -f "$conf.prev"
  $SUDO systemctl reload nginx
  say "Nginx: $DOMAIN → 127.0.0.1:$APP_PORT"

  # Dopo una riscrittura il certificato già esistente va reinstallato nella nuova configurazione.
  if [ -d "/etc/letsencrypt/live/$DOMAIN" ] && command -v certbot >/dev/null; then
    $SUDO certbot install --nginx --cert-name "$DOMAIN" -d "$DOMAIN" --redirect --non-interactive >/dev/null 2>&1 \
      && say "HTTPS reinstallato" || say "⚠️  certificato presente ma non reinstallato: certbot --nginx -d $DOMAIN"
  fi
}

ensure_https() {
  [ "$WANT_HTTPS" = 1 ] || return 0
  if [ -d "/etc/letsencrypt/live/$DOMAIN" ]; then say "HTTPS già attivo per $DOMAIN"; return 0; fi
  if ! command -v certbot >/dev/null; then
    say "installo certbot…"
    $SUDO apt-get install -y -qq certbot python3-certbot-nginx >/dev/null
  fi
  local email=(--register-unsafely-without-email)
  [ -n "$LETSENCRYPT_EMAIL" ] && email=(-m "$LETSENCRYPT_EMAIL")
  if $SUDO certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos "${email[@]}" --redirect; then
    say "HTTPS attivo: https://$DOMAIN/"
  else
    say "⚠️  certificato non ottenuto: il DNS di $DOMAIN punta a questo server? la porta 80 è aperta?"
  fi
}

prune() {
  local keep="$KEEP_RELEASES" cur
  cur="$(current_release)"
  ls -1 "$REMOTE_DIR/releases" 2>/dev/null | sort -r | tail -n +"$((keep + 1))" | while read -r r; do
    [ "$r" = "$cur" ] || $SUDO rm -rf "$REMOTE_DIR/releases/$r"
  done
}

activate() {
  # Sposta "current" sulla release indicata e riavvia; se non risponde torna a quella prima.
  local target="$1" previous
  previous="$(current_release)"
  $SUDO ln -sfn "$REMOTE_DIR/releases/$target" "$REMOTE_DIR/current.tmp"
  $SUDO mv -T "$REMOTE_DIR/current.tmp" "$REMOTE_DIR/current"
  $SUDO systemctl restart "$SERVICE_NAME"
  if health; then
    say "✅ servizio attivo con la release $target"
    return 0
  fi
  echo "❌ La release $target non risponde su 127.0.0.1:$APP_PORT. Ultimi log:"
  $SUDO journalctl -u "$SERVICE_NAME" -n 25 --no-pager || true
  if [ -n "$previous" ] && [ "$previous" != "$target" ]; then
    echo "↩️  Ripristino la release $previous…"
    $SUDO ln -sfn "$REMOTE_DIR/releases/$previous" "$REMOTE_DIR/current.tmp"
    $SUDO mv -T "$REMOTE_DIR/current.tmp" "$REMOTE_DIR/current"
    $SUDO systemctl restart "$SERVICE_NAME"
    health && say "release $previous di nuovo attiva" || say "⚠️  anche la release precedente non risponde"
  fi
  # Una release nuova che non parte si elimina (resta nei log); una vecchia scelta con rollback no.
  if [ "${2:-}" = new ] && [ "$(current_release)" != "$target" ]; then $SUDO rm -rf "$REMOTE_DIR/releases/$target"; fi
  exit 1
}

case "$ACTION" in
  deploy)
    archive="$REMOTE_DIR/incoming/$RELEASE.tgz"
    [ -f "$archive" ] || { echo "❌ pacchetto non trovato: $archive"; exit 1; }
    ensure_node
    $SUDO mkdir -p "$REMOTE_DIR/releases/$RELEASE"
    $SUDO tar --warning=no-unknown-keyword -xzf "$archive" -C "$REMOTE_DIR/releases/$RELEASE" 2>/dev/null \
      || $SUDO tar -xzf "$archive" -C "$REMOTE_DIR/releases/$RELEASE"
    $SUDO rm -f "$archive"
    # File leggibili dal servizio, non modificabili.
    $SUDO chown -R root:root "$REMOTE_DIR/releases/$RELEASE"
    $SUDO chmod -R a+rX,go-w "$REMOTE_DIR/releases" 2>/dev/null || true
    # Cartella delle regole salvate: scrivibile solo dal servizio.
    $SUDO mkdir -p "$REMOTE_DIR/data"
    check_port
    write_unit
    if [ "$(grep -m1 '^User=' "$UNIT" | cut -d= -f2)" = "$APP_USER" ]; then $SUDO chown -R "$APP_USER" "$REMOTE_DIR/data"; fi
    $SUDO chmod 750 "$REMOTE_DIR/data"
    activate "$RELEASE" new
    write_nginx
    ensure_https
    prune
    ;;
  status)
    echo "   release attiva: $(current_release || echo nessuna)"
    $SUDO systemctl --no-pager --lines=5 status "$SERVICE_NAME" || true
    if health; then echo "   ✅ /health/ready risponde su 127.0.0.1:$APP_PORT"; else echo "   ❌ /health/ready non risponde"; fi
    [ -f "$REMOTE_DIR/current/release.json" ] && cat "$REMOTE_DIR/current/release.json"
    [ -d "/etc/letsencrypt/live/$DOMAIN" ] && echo "   HTTPS: certificato presente" || echo "   HTTPS: non configurato (npm run deploy:server -- --https)"
    ;;
  releases)
    cur="$(current_release)"
    ls -1 "$REMOTE_DIR/releases" 2>/dev/null | sort -r | while read -r r; do
      if [ "$r" = "$cur" ]; then echo "   * $r (attiva)"; else echo "     $r"; fi
    done
    ;;
  rollback)
    cur="$(current_release)"
    prev="$(ls -1 "$REMOTE_DIR/releases" | sort -r | awk -v c="$cur" 'f { print; exit } $0 == c { f = 1 }')"
    [ -n "$prev" ] || { echo "❌ nessuna release precedente a $cur"; exit 1; }
    echo "↩️  $cur → $prev"
    activate "$prev"
    ;;
esac
