#!/bin/zsh
# Signing in, against a private hop: asked at first, in with a code, kept, and
# asked again once hop ends that sign-in. Its own Keychain item; nothing shown.
#   ./tests/sign-in.sh
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'node tests/sign-in/hop.js stop "$work" || true; rm -rf "$work"' EXIT
mkdir -p "$work/src"
cp Sources/Hop/{App,Server,WebWindow,Downloads,UsageMenuBar,UsageMark,ViewPopups,AnswerNotes,SignIn}.swift "$work/src/"
sed -i '' -e "s/\"hop for Mac\"$/\"hop for Mac test $$\"/" "$work/src/Server.swift"
sed -i '' -e 's/private var windows/var windows/' -e 's/w\.showWindow(nil)//' -e 's/w\.window?\.makeKeyAndOrderFront(nil)//' -e 's/NSApp\.activate(ignoringOtherApps: true)//' "$work/src/App.swift"
grep -q "hop for Mac test $$" "$work/src/Server.swift"
node tests/sign-in/hop.js start "$work"
swiftc -o "$work/sign-in" "$work"/src/*.swift tests/sign-in/main.swift 2>&1 | grep -v 'warning:' | grep 'error' >&2 || true
HOP_HOME="$work/home" perl -e 'alarm 60; exec @ARGV' "$work/sign-in" "$PWD/tests/sign-in/hop.js" "$work" 2>&1 | grep -v '^\[hop\]'
