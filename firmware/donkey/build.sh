#!/bin/sh
# SPDX-License-Identifier: BSD-3-Clause
# Builds Donkey for the FM-1: the wavetables, then fm1-base's build (base/tools/build.py) of app/.
#   firmware/donkey/build.sh                 app/build/donkey.fwsc (JIELI_TOOLCHAIN, AC79_SDK)
#   firmware/donkey/build.sh --release 0.1   app/build/donkey-0.1.fwsc
#   firmware/donkey/build.sh --host          the host simulator (cc only)
# The base is a git submodule (firmware/donkey/base), fetched here when it is missing.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -f "$HERE/base/tools/build.py" ] || git -C "$HERE" submodule update --init --recursive base
node "$HERE/../../scripts/donkey-tables.mjs"
cd "$HERE"
exec python3 base/tools/build.py app "$@"
