#!/bin/bash
# Deploy di Mapping Lab su un server Linux con Nginx (es. develop.liviero.site).
#
#   npm run deploy:server                  build locale, upload, servizio systemd, Nginx, health check
#   npm run deploy:server -- --https       come sopra + certificato Let's Encrypt (la prima volta)
#   npm run deploy:server -- --skip-build  usa la build già presente
#   npm run deploy:server -- --bump patch  prima aumenta la versione (patch | minor | major), commit e tag
#   npm run deploy:server -- status        stato del servizio, release attiva, health
#   npm run deploy:server -- logs          log del servizio in tempo reale
#   npm run deploy:server -- rollback      torna alla release precedente
#   npm run deploy:server -- releases      elenco delle release sul server
#
# Altre opzioni: --nginx (riscrive la configurazione Nginx del dominio), --password (cambia la password
# dell'accesso protetto), --env <file> (configurazione diversa da deploy/server/deploy.env).
#
# Come funziona: l'app è un solo processo Node (server.cjs, senza node_modules) che serve interfaccia e API.
# Ogni deploy crea una release in REMOTE_DIR/releases/<data>, sposta il link "current" e riavvia il servizio;
# se l'health check fallisce torna da solo alla release precedente.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_FILE="$ROOT/deploy/server/deploy.env"
ACTION="deploy"
SKIP_BUILD=0
WANT_HTTPS=0
WANT_NGINX=0
WANT_PASSWORD=0
BUMP=""

while [ $# -gt 0 ]; do
  case "$1" in
    deploy|status|logs|rollback|releases) ACTION="$1" ;;
    --skip-build) SKIP_BUILD=1 ;;
    --https) WANT_HTTPS=1 ;;
    --nginx) WANT_NGINX=1 ;;
    --password) WANT_PASSWORD=1 ;;
    --bump) shift; BUMP="${1:-}"; case "$BUMP" in patch|minor|major) ;; *) echo "❌ --bump vuole patch, minor o major"; exit 1 ;; esac ;;
    --env) shift; ENV_FILE="$1" ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "❌ Opzione sconosciuta: $1 (vedi --help)"; exit 1 ;;
  esac
  shift
done

# ── configurazione ──────────────────────────────────────────────────────────────────
if [ ! -f "$ENV_FILE" ]; then
  echo "❌ Manca $ENV_FILE"
  echo "   cp deploy/server/deploy.env.example deploy/server/deploy.env   e compila i valori"
  exit 1
fi
# shellcheck disable=SC1090
. "$ENV_FILE"
SSH_PORT="${SSH_PORT:-22}"
SERVER_USER="${SERVER_USER:-root}"
APP_PORT="${APP_PORT:-3101}"
SERVICE_NAME="${SERVICE_NAME:-mapping-lab}"
REMOTE_DIR="${REMOTE_DIR:-/var/www/${DOMAIN:-}}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
MAX_BODY_MB="${MAX_BODY_MB:-20}"
MAX_EVIDENCE_ROWS="${MAX_EVIDENCE_ROWS:-2000}"
LETSENCRYPT_EMAIL="${LETSENCRYPT_EMAIL:-}"
AUTH_USER="${AUTH_USER:-}"
if [ -z "${SERVER_IP:-}" ]; then echo "❌ SERVER_IP non impostato in $ENV_FILE"; exit 1; fi
if [ -z "${DOMAIN:-}" ]; then echo "❌ DOMAIN non impostato in $ENV_FILE"; exit 1; fi
case "$REMOTE_DIR" in /var/www/?*|/opt/?*|/srv/?*) ;; *) echo "❌ REMOTE_DIR deve stare sotto /var/www, /opt o /srv (ora: $REMOTE_DIR)"; exit 1 ;; esac
case "$APP_PORT" in ''|*[!0-9]*) echo "❌ APP_PORT non è un numero"; exit 1 ;; esac

# Una sola connessione SSH riusata da tutti i comandi: la password (se serve) si chiede una volta.
# Percorso corto (su macOS TMPDIR è troppo lungo per un socket): %C è un hash di utente, host e porta.
SSH_CTL="/tmp/mapping-lab-ssh-%C"
SSH_OPTS=(-p "$SSH_PORT" -o ControlMaster=auto -o "ControlPath=$SSH_CTL" -o ControlPersist=120 -o ServerAliveInterval=20)
TARGET="$SERVER_USER@$SERVER_IP"
remote() { ssh "${SSH_OPTS[@]}" "$TARGET" "$@"; }
cleanup() { ssh "${SSH_OPTS[@]}" -O exit "$TARGET" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# Script remoto: variabili passate in modo sicuro (printf %q) + funzioni comuni.
remote_script() {
  local action="$1"
  {
    for v in DOMAIN APP_PORT SERVICE_NAME REMOTE_DIR KEEP_RELEASES MAX_BODY_MB MAX_EVIDENCE_ROWS LETSENCRYPT_EMAIL AUTH_USER RELEASE WANT_HTTPS WANT_NGINX AUTH_HASH; do
      eval "val=\${$v:-}"
      printf '%s=%q\n' "$v" "$val"
    done
    printf 'ACTION=%q\n' "$action"
    # Tutto dentro una funzione: bash legge lo script intero prima di eseguirlo, così nessun comando
    # remoto (apt-get, certbot…) può "mangiarsi" il resto dello script dallo stdin.
    echo 'main() {'
    cat "$ROOT/deploy/server/remote.sh"
    echo '}'
    echo 'main < /dev/null'
  } | remote "bash -s"
}

echo "Mapping Lab → $DOMAIN ($TARGET, porta interna $APP_PORT)"

case "$ACTION" in
  status|logs|rollback|releases)
    RELEASE="" AUTH_HASH=""
    if [ "$ACTION" = logs ]; then remote "journalctl -u $SERVICE_NAME -f -n 50"; else remote_script "$ACTION"; fi
    exit $?
    ;;
esac

# ── 1. versione e build locale ────────────────────────────────────────────────────────
cd "$ROOT"
if [ -n "$BUMP" ]; then
  # Nuova versione in package.json; con git: commit "chore(release): vX" e tag vX (il push resta a te).
  npm version "$BUMP" --no-git-tag-version >/dev/null
  NEW_VERSION="$(node -p "require('./package.json').version")"
  echo "🔖 Versione $NEW_VERSION"
  if git rev-parse --git-dir >/dev/null 2>&1; then
    git add package.json $( [ -f package-lock.json ] && echo package-lock.json )
    git commit -q -m "chore(release): v$NEW_VERSION" && git tag -a "v$NEW_VERSION" -m "Mapping Lab $NEW_VERSION" \
      && echo "   commit e tag v$NEW_VERSION creati (per GitHub: git push --follow-tags)"
  fi
  SKIP_BUILD=0
fi
if [ "$SKIP_BUILD" = 0 ] && git rev-parse --git-dir >/dev/null 2>&1 && [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "ℹ️  Ci sono modifiche non salvate in git: vanno nel deploy, ma il commit della release non le identifica."
fi
if [ "$SKIP_BUILD" = 0 ]; then
  echo "🔨 Build (typecheck, interfaccia, servizio)…"
  APP_COMMIT="$(git rev-parse --short HEAD 2>/dev/null || true)" npm run build
fi
for f in apps/api/dist/server.cjs apps/web/dist/index.html apps/api/openapi.yaml; do
  [ -f "$f" ] || { echo "❌ Manca $f: lancia npm run build (o togli --skip-build)"; exit 1; }
done

VERSION="$(node -p "require('./package.json').version")"
COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
RELEASE="$(date +%Y%m%d-%H%M%S)-$COMMIT"

# ── 2. pacchetto ───────────────────────────────────────────────────────────────────
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"; cleanup' EXIT
mkdir -p "$STAGE/release/public"
cp apps/api/dist/server.cjs apps/api/openapi.yaml "$STAGE/release/"
cp -R apps/web/dist/. "$STAGE/release/public/"
printf '{ "version": "%s", "commit": "%s", "release": "%s", "built": "%s" }\n' "$VERSION" "$COMMIT" "$RELEASE" "$(date -u +%FT%TZ)" > "$STAGE/release/release.json"
# COPYFILE_DISABLE: niente file ._* di macOS nel pacchetto.
# Su macOS (bsdtar) anche senza attributi estesi (quarantena ecc.), che il tar di Linux non conosce.
TAR_OPTS=()
if tar --version 2>/dev/null | grep -q bsdtar; then TAR_OPTS=(--no-xattrs --no-mac-metadata); fi
COPYFILE_DISABLE=1 tar "${TAR_OPTS[@]+"${TAR_OPTS[@]}"}" -czf "$STAGE/release.tgz" -C "$STAGE/release" .
echo "📦 Release $RELEASE ($(du -h "$STAGE/release.tgz" | cut -f1))"

# ── 3. password dell'accesso protetto (solo l'hash va sul server) ────────────────────
AUTH_HASH=""
if [ -n "$AUTH_USER" ]; then
  HAS_HTPASSWD="$(remote "test -s /etc/nginx/htpasswd-$DOMAIN && echo yes || echo no")"
  if [ "$HAS_HTPASSWD" = no ] || [ "$WANT_PASSWORD" = 1 ]; then
    command -v openssl >/dev/null || { echo "❌ serve openssl per creare la password"; exit 1; }
    while :; do
      read -r -s -p "🔐 Password per l'utente '$AUTH_USER' su $DOMAIN: " P1; echo
      read -r -s -p "   Ripeti la password: " P2; echo
      if [ -n "$P1" ] && [ "$P1" = "$P2" ]; then break; fi
      echo "   Le password non coincidono (o sono vuote), riprova."
    done
    AUTH_HASH="$AUTH_USER:$(printf '%s' "$P1" | openssl passwd -apr1 -stdin)"
    unset P1 P2
  fi
fi

# ── 4. upload e attivazione ─────────────────────────────────────────────────────────
echo "📤 Upload…"
remote "mkdir -p '$REMOTE_DIR/incoming'"
scp -q -P "$SSH_PORT" -o "ControlPath=$SSH_CTL" "$STAGE/release.tgz" "$TARGET:$REMOTE_DIR/incoming/$RELEASE.tgz"

echo "🚀 Attivazione sul server…"
remote_script deploy

# ── 5. controllo dall'esterno ──────────────────────────────────────────────────────
echo "🌍 Controllo dall'esterno…"
for scheme in https http; do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$scheme://$DOMAIN/health/ready" || true)"
  if [ "$code" = 200 ]; then echo "✅ $scheme://$DOMAIN/ risponde"; break; fi
  if [ "$scheme" = http ]; then
    echo "⚠️  $DOMAIN non risponde da qui (codice: ${code:-nessuno})."
    echo "   Controlla che il record DNS A di $DOMAIN punti a $SERVER_IP e che le porte 80/443 siano aperte."
  fi
done
echo ""
ONLINE="$(curl -s --max-time 10 "https://$DOMAIN/health" 2>/dev/null || curl -s --max-time 10 "http://$DOMAIN/health" 2>/dev/null || true)"
case "$ONLINE" in *"\"version\":\"$VERSION\""*) echo "✅ Online risponde la versione $VERSION" ;; *version*) echo "⚠️  Online risponde: $ONLINE (attesa $VERSION)" ;; esac
echo "✅ Deploy completato: release $RELEASE (versione $VERSION)"
echo "   Stato: npm run deploy:server -- status · Log: npm run deploy:server -- logs · Indietro: npm run deploy:server -- rollback"
