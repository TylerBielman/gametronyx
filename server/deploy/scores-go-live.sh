#!/usr/bin/env bash
# Gametronyx leaderboard go-live, run ON THE BOX as root. Any SSH client works; nothing to install on your side.
# It is also how updates ship: re-run it after pulling.
#
#   ssh root@noeasywayup.com
#   git clone https://github.com/TylerBielman/gametronyx /opt/gametronyx-src 2>/dev/null || git -C /opt/gametronyx-src pull --ff-only
#   bash /opt/gametronyx-src/server/deploy/scores-go-live.sh
#
# What it does:
#   - checks: root, Docker, the accounts API answering on 127.0.0.1:8001, DNS for scores.gametronyx.com;
#   - builds the new image while the old one keeps serving;
#   - copies server/ to /opt/gametronyx-scores (data/ is kept), with a safety copy of the scores database;
#   - copies the playtest email key (RESEND_API_KEY_GTX) from the accounts API's env file into email.env (mode 600),
#     so the key never sits in this repo and nobody has to paste it;
#   - (re)starts the container and waits for it to be healthy;
#   - installs the scores.gametronyx.com web server config and its HTTPS certificate, and makes sure the existing
#     config also serves /api/playtest/ (playtest seasons, DESIGN §17);
#   - once DNS for proto.gametronyx.com points here, gets its certificate and installs its web server config (private
#     prototypes, DESIGN §18). Until then it only prints a note: a missing proto record never stops a deploy;
#   - checks everything.
#
# It never changes the accounts API, its database, NEWU or api.gametronyx.com (it only reads the email key).
set -Eeuo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC="$REPO/server"
DEST=/opt/gametronyx-scores
HOST=scores.gametronyx.com
VHOST=/etc/nginx/sites-available/$HOST
SNIPPET=/etc/nginx/snippets/gametronyx-playtest.conf
ACCOUNTS_ENV=/opt/efdungeon-accounts/backend/.env.production
PORT=8004
COMPOSE=(docker compose -f docker-compose.prod.yml)

step() { printf '\n==> %s\n' "$*"; }
fail() {
  trap - ERR
  printf '\n!! STOPPED: %s\n   Nothing after this point ran. Copy everything above and send it to Claude.\n' "$*" >&2
  exit 1
}
trap 'fail "the command on line $LINENO failed"' ERR

healthy() { curl -fsS "http://127.0.0.1:$PORT/api/leaderboards/health" >/dev/null 2>&1; }

step "1/6 Checks"
[ "$(id -u)" = 0 ] || fail "run this as root (ssh root@noeasywayup.com first)"
[ -f "$SRC/src/app.ts" ] || fail "$SRC doesn't look like the leaderboard server; pull the gametronyx repo first"
docker compose version >/dev/null 2>&1 || fail "docker compose isn't available"
curl -fsS http://127.0.0.1:8001/api/health >/dev/null 2>&1 ||
  fail "the accounts API isn't answering on 127.0.0.1:8001; the leaderboard needs it to recognise players"
getent hosts "$HOST" >/dev/null || fail "$HOST doesn't resolve yet (add the Cloudflare DNS record, DNS only, then wait a few minutes)"
# Port 8004 must be free, or already ours.
if ! healthy && (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then
  fail "something else is using port $PORT; pick a free port in docker-compose.prod.yml and the nginx file"
fi
printf '    from %s (%s)\n' "$REPO" "$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo 'no git')"

step "2/6 Build the new image (the running server keeps serving)"
STAGE="$(mktemp -d)"
tar -C "$SRC" --exclude=./node_modules --exclude=./dist --exclude=./data -cf - . | tar -C "$STAGE" -xf -
(cd "$STAGE" && "${COMPOSE[@]}" build --pull)
echo "    built"

step "3/6 Copy the server to $DEST (keeping its data)"
mkdir -p "$DEST/data/backups"
if [ -f "$DEST/data/scores.db" ]; then
  (cd "$DEST" && "${COMPOSE[@]}" stop)
  safety="$DEST/data/backups/before-deploy-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$safety"
  cp -p "$DEST"/data/scores.db* "$safety/"
  echo "    safety copy in $safety"
fi
find "$DEST" -mindepth 1 -maxdepth 1 ! -name data -exec rm -rf {} +
tar -C "$STAGE" -cf - . | tar -C "$DEST" -xf -
rm -rf "$STAGE"
chown -R 1000:1000 "$DEST/data"  # the image runs as `node` (uid 1000)

# Playtest email: the same Resend key and reply-to the accounts API uses. Read, never printed.
envval() { [ -f "$ACCOUNTS_ENV" ] && grep -E "^$1=" "$ACCOUNTS_ENV" | tail -n 1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true; }
umask 077
{
  key="$(envval RESEND_API_KEY_GTX)"
  [ -n "$key" ] && printf 'RESEND_API_KEY=%s\n' "$key"
  reply="$(envval EMAIL_REPLY_TO)"
  [ -n "$reply" ] && printf 'EMAIL_REPLY_TO=%s\n' "$reply"
  from="$(envval EMAIL_FROM)"
  [ -n "$from" ] && printf 'EMAIL_FROM=%s\n' "$from"
  true
} >"$DEST/email.env"
umask 022
chmod 600 "$DEST/email.env"
if grep -q '^RESEND_API_KEY=' "$DEST/email.env"; then
  echo "    playtest email key copied from the accounts API"
else
  echo "    WARNING: no RESEND_API_KEY_GTX in $ACCOUNTS_ENV, so playtest emails will be recorded but not sent"
fi

step "4/6 Start the leaderboard server"
(cd "$DEST" && "${COMPOSE[@]}" up -d --build)
for _ in $(seq 1 30); do healthy && break; sleep 1; done
healthy || { (cd "$DEST" && "${COMPOSE[@]}" logs --tail 40) || true; fail "the server didn't come up on 127.0.0.1:$PORT (logs above)"; }
echo "    up on 127.0.0.1:$PORT"

step "5/6 $HOST (web server + HTTPS certificate)"
install -D -m 644 "$SRC/deploy/nginx-playtest-snippet.conf" "$SNIPPET"
if [ -f "$VHOST" ] && grep -q "managed by Certbot" "$VHOST"; then
  echo "    already installed with a certificate"
  # Older installs predate /api/playtest/: add the snippet to the existing config, keeping a copy to roll back to.
  if ! grep -q "gametronyx-playtest.conf" "$VHOST"; then
    cp -p "$VHOST" "$VHOST.before-playtest"
    sed -i 's|^\([[:space:]]*\)location /api/leaderboards/ {|\1include snippets/gametronyx-playtest.conf;\n\n&|' "$VHOST"
    grep -q "gametronyx-playtest.conf" "$VHOST" || { mv "$VHOST.before-playtest" "$VHOST"; fail "couldn't add /api/playtest/ to $VHOST"; }
    if ! nginx -t >/dev/null 2>&1; then
      nginx -t || true
      mv "$VHOST.before-playtest" "$VHOST"
      fail "nginx rejected the /api/playtest/ addition, so the old config was put back"
    fi
    echo "    added /api/playtest/"
  fi
  systemctl reload nginx
else
  install -m 644 "$SRC/deploy/nginx-scores-gametronyx.conf" "$VHOST"
  ln -sf "$VHOST" "/etc/nginx/sites-enabled/$HOST"
  if ! nginx -t >/dev/null 2>&1; then
    nginx -t || true
    rm -f "/etc/nginx/sites-enabled/$HOST"
    fail "nginx rejected the $HOST config, so it was disabled again"
  fi
  systemctl reload nginx
fi
# --keep-until-expiring makes re-runs a no-op.
certbot --nginx -d "$HOST" --non-interactive --agree-tos \
  --register-unsafely-without-email --redirect --keep-until-expiring
echo "    https://$HOST is set up"

# Private prototypes (DESIGN §18). Every failure here is a warning, so the leaderboard and playtests still ship.
PROTO=proto.gametronyx.com
PROTO_VHOST=/etc/nginx/sites-available/$PROTO
PROTO_STATE=off
setup_proto() {
  if ! getent hosts "$PROTO" >/dev/null; then
    echo "    $PROTO isn't in DNS yet (Cloudflare CNAME proto -> api.gametronyx.com, DNS only, LAUNCH_CHECKLIST Part J); skipped"
    return 0
  fi
  if [ ! -f "/etc/letsencrypt/live/$PROTO/fullchain.pem" ]; then
    install -m 644 "$SRC/deploy/nginx-proto-bootstrap.conf" "$PROTO_VHOST" || return 1
    ln -sf "$PROTO_VHOST" "/etc/nginx/sites-enabled/$PROTO" || return 1
    nginx -t >/dev/null 2>&1 && systemctl reload nginx || { rm -f "/etc/nginx/sites-enabled/$PROTO"; nginx -t; return 1; }
    certbot certonly --nginx -d "$PROTO" --non-interactive --agree-tos --register-unsafely-without-email || return 1
  fi
  [ -f "$PROTO_VHOST" ] && cp -p "$PROTO_VHOST" "$PROTO_VHOST.previous"
  install -m 644 "$SRC/deploy/nginx-proto-gametronyx.conf" "$PROTO_VHOST" || return 1
  ln -sf "$PROTO_VHOST" "/etc/nginx/sites-enabled/$PROTO" || return 1
  if ! nginx -t >/dev/null 2>&1; then
    nginx -t || true
    if [ -f "$PROTO_VHOST.previous" ]; then mv "$PROTO_VHOST.previous" "$PROTO_VHOST"; else rm -f "/etc/nginx/sites-enabled/$PROTO"; fi
    return 1
  fi
  systemctl reload nginx || return 1
  PROTO_STATE=on
  echo "    https://$PROTO is set up"
}
step "5b/6 $PROTO (private prototypes)"
setup_proto || echo "    WARNING: $PROTO isn't set up (see above). The leaderboard and playtests are unaffected."

step "6/6 Checks"
bad=0
check() {  # check <label> <command...>
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "    OK    $label"; else echo "    FAIL  $label"; bad=1; fi
}
check "leaderboard server is healthy" healthy
check "https://$HOST answers" curl -fsS --resolve "$HOST:443:127.0.0.1" "https://$HOST/api/leaderboards/health"
check "Jerboa's board is open" bash -c \
  "curl -fsS --resolve $HOST:443:127.0.0.1 https://$HOST/api/leaderboards/jerboa | grep -q '\"season\"'"
check "browsers on gametronyx.com may call it" bash -c \
  "curl -fsS -o /dev/null -D - -X OPTIONS -H 'Origin: https://gametronyx.com' -H 'Access-Control-Request-Method: POST' \
   --resolve $HOST:443:127.0.0.1 https://$HOST/api/leaderboards/jerboa/scores | grep -qi '^access-control-allow-origin: https://gametronyx.com'"
check "playtest seasons answer at https://$HOST/api/playtest/" bash -c \
  "curl -sS -o /dev/null -w '%{http_code}' --resolve $HOST:443:127.0.0.1 https://$HOST/api/playtest/me | grep -q '^401$'"
check "the accounts API still answers" curl -fsS http://127.0.0.1:8001/api/health
if [ "$PROTO_STATE" = on ]; then
  check "https://$PROTO shows its password page" bash -c \
    "curl -fsS --resolve $PROTO:443:127.0.0.1 https://$PROTO/ | grep -q 'Gametronyx'"
fi

trap - ERR
if [ "$bad" = 0 ]; then
  printf '\nALL DONE. The leaderboard is live at https://%s\n' "$HOST"
else
  printf '\n!! Some checks failed. Copy everything above and send it to Claude.\n'
  exit 1
fi
