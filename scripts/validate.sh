#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
output=$(mktemp -d)
trap 'rm -rf -- "$output"' EXIT
bundle exec jekyll build --destination "$output"
python3 -m unittest discover -s tests -v
node --check assets/js/locale.js
node --check assets/js/search.js
node tests/locale_runtime.cjs "$output"
python3 scripts/audit_build.py "$output"
git diff --check
