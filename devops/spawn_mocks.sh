#!/bin/bash
# Mock robots for C2 testing: one container per robot on the c2_mock_net bridge, each with its own
# fixed IP (C2 tells robots apart by IP). Each serves its fault page on <ip>:3001 (C2's Robot UI link).
#
# usage: devops/spawn_mocks.sh up N [--register]   start mock_01..mock_N (--register: add them to C2)
#        devops/spawn_mocks.sh down [--unregister]  stop and remove them (--unregister: delete mock_* from C2)
#        devops/spawn_mocks.sh logs K                follow mock K's log
#   MOCK_SUBNET   first three octets of the network (default 172.30.0)
#   C2_MOCK_IMAGE image (default ghcr.io/piuslim373/c2_mock_image:0.1.0)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${C2_MOCK_IMAGE:-ghcr.io/piuslim373/c2_mock_image:0.1.0}
PREFIX=${MOCK_SUBNET:-172.30.0}
NET=c2_mock_net
GATEWAY=$PREFIX.1
C2_PORT=$(grep -sE '^C2_PORT=' "$ROOT/app/.env" | cut -d= -f2 || true)
C2_PORT=${C2_PORT:-3010}
C2=http://127.0.0.1:$C2_PORT/api/fleet

die() { echo "spawn_mocks: $*" >&2; exit 1; }
name_of() { printf 'c2_mock_%02d' "$1"; }
id_of() { printf 'mock_%02d' "$1"; }
ip_of() { echo "$PREFIX.$((10 + $1))"; }

json_len() { python3 -c 'import json,sys; print(len(json.load(sys.stdin)))'; }

ensure_network() {
    docker network inspect "$NET" > /dev/null 2>&1 && return
    docker network create --subnet "$PREFIX.0/24" --gateway "$GATEWAY" "$NET" > /dev/null \
        || die "could not create $NET on $PREFIX.0/24 (subnet in use? set MOCK_SUBNET)"
}

check_reachable() {
    docker run --rm --network "$NET" "$IMAGE" python -c "
import socket
for port in (1883, $C2_PORT):
    socket.create_connection(('$GATEWAY', port), timeout=3).close()
" > /dev/null 2>&1 && return
    echo "spawn_mocks: containers on $NET cannot reach C2 at $GATEWAY (ports 1883, $C2_PORT)." >&2
    echo "  Is C2 running? If it is, the firewall blocks them; allow the mock subnet once:" >&2
    echo "    sudo ufw allow from $PREFIX.0/24 to any port 1883,$C2_PORT proto tcp" >&2
    exit 1
}

register() {
    local id=$1 ip=$2
    if curl -sf "$C2/robots/$id" | python3 -c "import json,sys; sys.exit(json.load(sys.stdin).get('ip') != '$ip')" 2> /dev/null; then
        echo "  $id already registered at $ip"
        return
    fi
    for _ in $(seq 60); do
        if [ "$(curl -sf "$C2/pending?ip=$ip" | json_len 2> /dev/null || echo 0)" -gt 0 ]; then
            curl -sf -X POST "$C2/robots" -H 'Content-Type: application/json' -d "{\"ip\":\"$ip\"}" > /dev/null \
                && { echo "  $id registered at $ip"; return; }
        fi
        sleep 0.5
    done
    echo "  $id: not registered (no handshake from $ip within 30 s, see: devops/spawn_mocks.sh logs ${id#mock_})"
}

cmd_up() {
    local n=${1:-} reg=${2:-}
    [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -ge 1 ] && [ "$n" -le 89 ] || die "up needs N between 1 and 89"
    [ -z "$reg" ] || [ "$reg" = --register ] || die "unknown option $reg"
    docker image inspect "$IMAGE" > /dev/null 2>&1 || die "no image $IMAGE (see devops/c2_mock.Dockerfile)"
    ensure_network
    check_reachable
    for k in $(seq "$n"); do
        local name; name=$(name_of "$k")
        if docker ps -a --format '{{.Names}}' | grep -qx "$name"; then
            echo "  $name already exists, skipped"
            continue
        fi
        docker run -d --name "$name" --network "$NET" --ip "$(ip_of "$k")" \
            -e ROBOT_ID="$(id_of "$k")" -e C2_IP="$GATEWAY" -e C2_PORT="$C2_PORT" \
            -e PYTHONDONTWRITEBYTECODE=1 \
            -v /etc/localtime:/etc/localtime:ro -v "$ROOT/src/c2_mock:/app:ro" \
            -v "$ROOT/src/mission_core:/core:ro" -e PYTHONPATH=/core \
            "$IMAGE" > /dev/null
    done
    if [ "$reg" = --register ]; then
        for k in $(seq "$n"); do register "$(id_of "$k")" "$(ip_of "$k")"; done
    fi
    echo
    for k in $(seq "$n"); do echo "  $(id_of "$k")  http://$(ip_of "$k"):3001"; done
}

cmd_down() {
    local unreg=${1:-}
    [ -z "$unreg" ] || [ "$unreg" = --unregister ] || die "unknown option $unreg"
    local names; names=$(docker ps -a --format '{{.Names}}' | grep -E '^c2_mock_[0-9]+$' || true)
    if [ -n "$names" ]; then
        # SIGTERM first: each mock says offline before it goes
        echo "$names" | xargs docker stop > /dev/null
        echo "$names" | xargs docker rm > /dev/null
        echo "spawn_mocks: removed $(echo "$names" | wc -l) mock(s)"
    fi
    if [ "$unreg" = --unregister ]; then
        for id in $(curl -sf "$C2/robots" | python3 -c "
import json, sys
print(' '.join(r['robot_id'] for r in json.load(sys.stdin) if r['robot_id'].startswith('mock_')))"); do
            curl -sf -X DELETE "$C2/robots/$id" > /dev/null && echo "  $id unregistered"
        done
    fi
}

case "${1:-}" in
    up) shift; cmd_up "$@" ;;
    down) shift; cmd_down "$@" ;;
    logs) [ -n "${2:-}" ] || die "logs needs K"; docker logs -f "$(name_of "$2")" ;;
    *) sed -n '2,10p' "$0"; exit 1 ;;
esac
