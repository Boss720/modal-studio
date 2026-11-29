#!/bin/bash
set -eu

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
url=http://127.0.0.1:8787
state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/modal-studio"
mkdir -p -- "$state_dir"
log="$state_dir/server.log"

fail() {
    printf '%s\n' "$1" >&2
    if command -v zenity >/dev/null && [[ -n ${DISPLAY:-}${WAYLAND_DISPLAY:-} ]]; then
        zenity --error --title="Modal Studio" --text="$1"
    fi
    exit 1
}

ready() {
    curl --noproxy '*' --fail --silent --max-time 1 "$url/api/health" |
        grep -q '"status":"ok"'
}

# Serialize startup so a double-click cannot start two servers.
exec 9>"$state_dir/start.lock"
flock 9
if ! ready; then
    [[ -x .venv/bin/modal-studio ]] || fail "Modal Studio dependencies are missing. Run uv sync in $PWD."
    # Prefer the user service when installed so only one supervisor owns the port.
    if systemctl --user cat modal-studio.service >/dev/null 2>&1; then
        systemctl --user start modal-studio.service 9>&- || true
        log="journalctl --user -u modal-studio"
        server_pid=
    else
        setsid .venv/bin/modal-studio </dev/null >"$log" 2>&1 9>&- &
        server_pid=$!
    fi
    for ((attempt = 0; attempt < 100; attempt++)); do
        ready && break
        [[ -z $server_pid ]] || kill -0 "$server_pid" 2>/dev/null || break
        sleep 0.25
    done
    ready || fail "Modal Studio could not start. See $log."
fi
exec 9>&-

xdg-open "$url" || fail "Open $url in your browser to use Modal Studio."
