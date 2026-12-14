#!/usr/bin/env bash
# Reproduce los fallos de acceso sobre el código ANTERIOR (por defecto
# f237963) en un directorio temporal, sin tocar el worktree.
#   scripts/repro-legacy.sh [commit]
set -euo pipefail
REF="${1:-f237963}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
git -C "$ROOT" archive "$REF" | tar -x -C "$TMP"
ln -s "$ROOT/node_modules" "$TMP/node_modules"
cp "$ROOT/vitest.config.ts" "$TMP/"
mkdir -p "$TMP/tests/helpers"
cp "$ROOT/tests/helpers/fakeSupabase.ts" "$ROOT/tests/helpers/setup.ts" "$TMP/tests/helpers/"
sed "s|\.\./helpers/|./helpers/|" "$ROOT/tests/repro-legacy/access.repro.ts" > "$TMP/tests/repro.test.ts"
cd "$TMP" && npx vitest run tests/repro.test.ts
