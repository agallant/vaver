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
python3 base/tools/build.py app "$@"
# fm1-base writes firmware.json's screenshot relative to this folder (the one that holds app/); hubs
# read it from the repository's root, where Donkey's folder is firmware/donkey.
for f in app/build/firmware.json firmware.json; do
    if [ -f "$f" ]; then
        sed -i.bak '\|"screenshot": "firmware/donkey/|!s|^\(  "screenshot": "\)|\1firmware/donkey/|' "$f"
        rm -f "$f.bak"
    fi
done
exit 0
