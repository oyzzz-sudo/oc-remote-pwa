#!/bin/zsh
# Deploy gateway code + web assets to your remote host and restart the docker container.
# Fully env-parameterized — no personal hosts/paths baked in. All targets come from env:
#
#   DEPLOY_HOST=user@host           required: ssh target of the machine running the gateway
#   DEPLOY_KEY=~/.ssh/id_ed25519    optional: ssh private key (default ~/.ssh/id_ed25519)
#   DEPLOY_DIR=apps/oc-remote-pwa   optional: dir relative to remote $HOME
#   DEPLOY_CONTAINER=oc-remote-pwa  optional: docker container name to restart
#
# Example:
#   DEPLOY_HOST=me@example.com ./deploy.sh
set -e
LOCAL_ROOT="$(cd "$(dirname "$0")/.." && pwd)" # repo root (this script lives in gateway/)
KEY="${DEPLOY_KEY:-$HOME/.ssh/id_ed25519}"
HOST="${DEPLOY_HOST:?DEPLOY_HOST=user@host is required}"
DIR="${DEPLOY_DIR:-apps/oc-remote-pwa}"
CONTAINER="${DEPLOY_CONTAINER:-oc-remote-pwa}"

ssh -i "$KEY" "$HOST" "mkdir -p ~/$DIR/gateway ~/$DIR/web"
# Never sync local runtime secrets/state: remote owns its own nodes.json/users.json/vapid.json/etc.
rsync -az --delete -e "ssh -i $KEY" \
  --exclude 'users.json' --exclude 'nodes.json' --exclude 'vapid.json' \
  --exclude 'push-subs.json' --exclude 'push-notify.json' --exclude 'push-prefs.json' \
  --exclude 'lastview.json' --exclude 'asr-usage.json' \
  --exclude 'trash/' --exclude 'uploads/' --exclude '.token' --exclude 'whisper-asr/.token' \
  --exclude '__pycache__/' --exclude '*.log' --exclude '.DS_Store' \
  "$LOCAL_ROOT/gateway/" "$HOST:$DIR/gateway/"
rsync -az --delete -e "ssh -i $KEY" "$LOCAL_ROOT/web/" "$HOST:$DIR/web/"
ssh -i "$KEY" "$HOST" "chmod 600 $DIR/gateway/nodes.json $DIR/gateway/users.json 2>/dev/null || true; docker restart $CONTAINER" >/dev/null
echo "deployed + container restarted"
