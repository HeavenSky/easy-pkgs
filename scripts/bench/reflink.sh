#!/usr/bin/env bash
# 在 Btrfs 临时卷上验证实际安装使用 reflink.
set -euo pipefail
command -v mkfs.btrfs || (sudo apt-get update -qq && sudo apt-get install -y btrfs-progs)
image=$(mktemp "$RUNNER_TEMP/np-clone.XXXXXXXX")
volume=$(mktemp -d "$RUNNER_TEMP/np-volume.XXXXXXXX")
truncate -s 3G "$image"
mkfs.btrfs -q "$image"
sudo mount -o loop,nodev,nosuid "$image" "$volume"
trap 'sudo umount "$volume"' EXIT
sudo chown "$(id -u):$(id -g)" "$volume"
TMPDIR="$volume" node --test --test-name-pattern 原始树 scripts/check/check-np-project.mjs
(cd "$volume"; TMPDIR="$volume" node "$GITHUB_WORKSPACE/scripts/bench/bench-np-store.mjs") > results/reflink.json
node -e 'const results=require("./results/reflink.json"); for(const size of ["many","large"]) require("assert")(results[size].medianMs.clone > 0)'
TMPDIR="$volume" node scripts/bench/bench-np-project.mjs > results/project-btrfs.json
node -e 'const rows=require("./results/project-btrfs.json").profiles.filter(r=>r.mode==="expanded" && r.phase==="P4"); require("assert")(rows.length===2 && rows.every(r=>r.copies.clone>0))'
