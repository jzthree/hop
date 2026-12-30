#!/bin/zsh
# Which answers notify, once each; nothing is posted.
#   ./tests/answer-notes.sh
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/src"
cp Sources/Hop/{App,Server,WebWindow,Downloads,UsageMenuBar,UsageMark,ViewPopups,AnswerNotes,SignIn}.swift "$work/src/"
swiftc -o "$work/answer-notes" "$work"/src/*.swift tests/answer-notes/main.swift 2>&1 | grep -v 'warning:' | grep 'error' >&2 || true
"$work/answer-notes"
