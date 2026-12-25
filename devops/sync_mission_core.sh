#!/bin/bash
# Copy the mission executor's logic (src/mission_core) into goaway_ws, where the robot's
# mission_executor node runs it. Edit it here only, then sync.
#
# usage: devops/sync_mission_core.sh [--check]    --check: only say if the copy is up to date
#   GOAWAY_WS_PATH  goaway_ws checkout (default: next to htxgrrt_c2)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC=$ROOT/src/mission_core/mission_core
WS=${GOAWAY_WS_PATH:-$(cd "$ROOT/.." && pwd)/goaway_ws}
DST=$WS/src/htxgrrt_robot_agent/mission_core
[ -d "$(dirname "$DST")" ] || { echo "sync_mission_core: no $(dirname "$DST")" >&2; exit 1; }

# The same sum as test_mission_core_copy.py in goaway_ws
hash_of() { (cd "$1" && cat $(ls ./*.py | LC_ALL=C sort)) | sha256sum | cut -d' ' -f1; }

if [ "${1:-}" = --check ]; then
    [ -f "$DST/SOURCE_HASH" ] && [ "$(hash_of "$SRC")" = "$(hash_of "$DST")" ] \
        && { echo "sync_mission_core: up to date"; exit 0; }
    echo "sync_mission_core: $DST differs, run devops/sync_mission_core.sh"; exit 1
fi
mkdir -p "$DST"
rm -f "$DST"/*.py
cp "$SRC"/*.py "$DST/"
hash_of "$DST" > "$DST/SOURCE_HASH"
echo "sync_mission_core: copied to $DST"
