#!/usr/bin/env bash
# 在隔离容器中验证 easy-gonz 的旧版 Node 兼容性.
set -euo pipefail
for version in $VERSIONS; do
    docker run --rm -v "$PWD/packages/easy-gonz:/w:ro" -w /w "node:$version" \
        sh -c 'node test/corpus.js && printf "a{b:c}" | node bin/gonzales.js -s css - > /dev/null'
done
