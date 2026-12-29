#!/bin/bash
# The npm package as someone installs it: packed, then installed in containers
# with neither a compiler nor Python, where it must open a real terminal.
#   npm run build && bash tests/install-smoke.sh [image…]
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
npm pack --silent --pack-destination "$work" >/dev/null
mv "$work"/hop2-*.tgz "$work/hop2.tgz"
cp tests/install-smoke.cjs "$work/"
chmod -R a+rX "$work"
ls -l "$work/hop2.tgz"
defaults=0
[ $# -gt 0 ] || { defaults=1; set -- node:20-bookworm-slim node:22-bookworm-slim node:24-bookworm-slim node:22-alpine; }
for image in "$@"; do
  echo "== $image"
  docker run --rm -v "$work:/pkg:ro" "$image" sh -ec '
    for tool in python3 g++ gcc make; do if command -v $tool >/dev/null; then echo "$tool is here: not a bare machine"; exit 1; fi; done
    npm install -g --no-audit --no-fund --loglevel=error /pkg/hop2.tgz
    node /pkg/install-smoke.cjs "$(npm root -g)/hop2"'
done
[ $defaults = 1 ] || exit 0
echo "== node:22-alpine, compiled there"
docker run --rm -v "$work:/pkg:ro" node:22-alpine sh -ec '
  apk add --quiet python3 make g++ bash
  npm_config_build_from_source=true npm install -g --no-audit --no-fund --loglevel=error /pkg/hop2.tgz
  node /pkg/install-smoke.cjs "$(npm root -g)/hop2" --compiled'
