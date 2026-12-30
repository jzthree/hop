#!/bin/zsh
# The menu bar's usage pies, worked out and drawn off screen.
#   ./tests/usage-mark.sh [out.png]
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/src"
# The test's own main, and the app's code without its entry point.
cp Sources/Hop/App.swift Sources/Hop/Server.swift Sources/Hop/SignIn.swift Sources/Hop/WebWindow.swift Sources/Hop/Downloads.swift Sources/Hop/UsageMenuBar.swift Sources/Hop/UsageMark.swift Sources/Hop/ViewPopups.swift Sources/Hop/AnswerNotes.swift "$work/src/"
swiftc -o "$work/usage-mark" "$work"/src/*.swift tests/usage-mark/main.swift 2>&1 | grep -v 'warning:' | grep . >&2 || true
"$work/usage-mark" "$@"
