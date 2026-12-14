#!/bin/bash
# Builds src/ into app/ (what the compose mounts): the UI bundle, its server, the c2_fleet package.
# usage: devops/build_app.sh        (then: docker compose -f app/c2-compose.yaml --env-file app/.env up -d)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
APP=$ROOT/app

(cd "$ROOT/src/c2_ui" && npm ci --no-audit --no-fund && npm run build)

mkdir -p "$APP/c2_ui" "$APP/c2_fleet"
rsync -a --delete "$ROOT/src/c2_ui/dist/" "$APP/c2_ui/dist/"
rsync -a --delete --exclude test/ "$ROOT/src/c2_ui/server/" "$APP/c2_ui/server/"
rsync -a --delete --exclude __pycache__/ "$ROOT/src/c2_fleet/c2_fleet/" "$APP/c2_fleet/"

# Data folders, owned by the user (c2_ui writes maps, c2_fleet photos, as C2_UID)
if [ -f "$APP/.env" ]; then
    DATA=$(grep -E '^C2_DATA_DIR=' "$APP/.env" | cut -d= -f2-)
    [ -n "$DATA" ] && mkdir -p "$DATA/mongo" "$DATA/maps" "$DATA/photos"
fi
echo "build_app: app/ updated"
