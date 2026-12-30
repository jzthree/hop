#!/bin/zsh
# What the window says about a download, from the click to the end.
#   ./tests/downloads.sh [folder for pictures of the card]
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
python3 tests/downloads/server.py > "$work/port" &
server=$!
trap 'kill $server 2>/dev/null; rm -rf "$work"' EXIT
mkdir -p "$work/src" "$work/saved"
cp Sources/Hop/{App,Server,WebWindow,Downloads,UsageMenuBar,UsageMark,ViewPopups,AnswerNotes,SignIn}.swift "$work/src/"
swiftc -o "$work/downloads" "$work"/src/*.swift tests/downloads/main.swift 2>&1 | grep -v 'warning:' | grep 'error' >&2 || true
"$work/downloads" "$(cat "$work/port")" "$work/saved" "$@"
