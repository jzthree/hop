#!/bin/zsh
# Which views pop up, and in what order; the window itself is not shown.
#   ./tests/view-popups.sh
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/src"
cp Sources/Hop/{App,Server,WebWindow,Downloads,UsageMenuBar,UsageMark,ViewPopups,AnswerNotes,SignIn}.swift "$work/src/"
swiftc -o "$work/view-popups" "$work"/src/*.swift tests/view-popups/main.swift 2>&1 | grep -v 'warning:' | grep 'error' >&2 || true
"$work/view-popups"
