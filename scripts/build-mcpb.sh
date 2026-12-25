#!/usr/bin/env bash
# Builds the MCPB bundle that a release ships and the MCP Registry points to.
# Usage: scripts/build-mcpb.sh <output.mcpb>   (after npm ci)
set -euo pipefail

case "${1:?usage: build-mcpb.sh <output.mcpb>}" in
  /*) out="$1" ;;
  *) out="$PWD/$1" ;;
esac
cd "$(dirname "$0")/.."
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

# Tracked files only: contexts/ of a working copy can hold private ones.
git ls-files -z contexts LICENSE README.md package.json package-lock.json \
  | tar --null -T - -cf - | tar -xf - -C "$stage"
node -e '
  const fs = require("fs");
  const manifest = JSON.parse(fs.readFileSync("mcpb/manifest.json", "utf8"));
  const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));
  fs.writeFileSync(process.argv[1], JSON.stringify({ ...manifest, version }, null, 2) + "\n");
' "$stage/manifest.json"

node node_modules/typescript/bin/tsc --outDir "$stage/dist" \
  --declaration false --declarationMap false --sourceMap false
(cd "$stage" && npm ci --omit=dev --ignore-scripts --prefer-offline --no-audit --no-fund >&2)

rm -f "$out"
(cd "$stage" && zip -qrX "$out" .)
