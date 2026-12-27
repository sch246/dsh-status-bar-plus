#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

TSC="./node_modules/.bin/tsc"
if [ ! -x "$TSC" ]; then
  echo "build: tsc not found — run \`pnpm install\` first" >&2
  exit 1
fi

CLIENT_ONLY="${1:-}"

if [ "$CLIENT_ONLY" != "--client-only" ]; then
  echo "=== Compiling host src → lib ($("$TSC" --version)) ==="
  "$TSC" -p tsconfig.json
fi

echo "=== Compiling client declarations → lib/types/client ==="
"$TSC" -p tsconfig.client.json

echo "=== Bundling client → lib/client.js ==="
./node_modules/.bin/tsdown

echo "=== Build complete ==="
ls -la lib/
