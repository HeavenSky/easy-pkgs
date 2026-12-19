#!/usr/bin/env bash
# 在当前 Node 版本下检查两个安装器的 SQLite 契约.
set -euo pipefail
for package in easy-np easy-npd; do
    (cd "packages/$package" && node ../../scripts/check/check-np-sqlite.cjs)
done
