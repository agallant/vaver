#!/bin/sh
# SPDX-License-Identifier: BSD-3-Clause
# The firmware's sound-engine checks on this computer: needs a C compiler and Node (for the tables).
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE/../../.."
OUT="${TMPDIR:-/tmp}/donkey-engine-test"
CC="${CC:-cc}"
node "$ROOT/scripts/donkey-tables.mjs"
mkdir -p "$OUT"
# -ffp-contract=off: the FM-1 has no fused multiply-add, so the host computes the same samples.
# The engine is held to the firmware's warnings (no float promoted to double); the test isn't.
SAN="-fsanitize=address,undefined -fno-sanitize-recover=all"
for f in donkey presets tables; do
    $CC -std=c99 -O2 -g -Wall -Wextra -Werror -Wdouble-promotion -ffp-contract=off $SAN \
        -c "$HERE/../app/engine/$f.c" -o "$OUT/$f.o"
done
$CC -std=c99 -O2 -g -Wall -Wextra -Werror -ffp-contract=off $SAN \
    "$HERE/engine_test.c" "$OUT/donkey.o" "$OUT/presets.o" "$OUT/tables.o" -lm -o "$OUT/engine_test"
"$OUT/engine_test"
