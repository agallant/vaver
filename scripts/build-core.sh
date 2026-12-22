#!/usr/bin/env bash
# Rebuilds the emulator core, src/engine/core/fm1_web.wasm, from fm1-emu (MIT) at a pinned commit.
# The .wasm is committed, so the app's build and CI need no Rust; run this only to move the core
# forward. Needs git, and cargo with the wasm32-unknown-unknown target
# (rustup target add wasm32-unknown-unknown).
#
#   scripts/build-core.sh [<fm1-emu commit>]
set -euo pipefail

COMMIT="${1:-$(cat "$(dirname "$0")/../src/engine/core/COMMIT")}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git -C "$WORK" init -q fm1-emu
git -C "$WORK/fm1-emu" fetch -q --depth 1 https://github.com/joakimeriksson/fm1-emu "$COMMIT"
git -C "$WORK/fm1-emu" checkout -q FETCH_HEAD

# As fm1-emu's web/build.sh: one codegen unit, a higher inline threshold, and the function table
# exported and growable (the JIT installs compiled blocks in it).
(
  cd "$WORK/fm1-emu"
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 \
  RUSTFLAGS="-Cllvm-args=-inline-threshold=2000 -Clink-arg=--export-table -Clink-arg=--growable-table" \
    cargo build --release --locked -p fm1-web --target wasm32-unknown-unknown --target-dir target/wasm
)

cp "$WORK/fm1-emu/target/wasm/wasm32-unknown-unknown/release/fm1_web.wasm" "$ROOT/src/engine/core/fm1_web.wasm"
cp "$WORK/fm1-emu/LICENSE" "$ROOT/src/engine/core/LICENSE"
# The commit built, not a branch or tag name that may move later.
git -C "$WORK/fm1-emu" rev-parse HEAD > "$ROOT/src/engine/core/COMMIT"
ls -l "$ROOT/src/engine/core/fm1_web.wasm"
