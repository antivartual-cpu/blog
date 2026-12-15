#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
repo=$PWD
report=$(mktemp -d /tmp/antivirtual-diagnostics.XXXXXXXX)
printf 'Reports: %s\n' "$report"
status=0
record() {
  local label=$1
  shift
  if "$@" >"$report/$label.log" 2>&1; then
    printf '%s: completed\n' "$label"
  else
    printf '%s: failed or unavailable (see %s/%s.log)\n' "$label" "$report" "$label"
    status=1
  fi
}
record static bash scripts/validate.sh
if [[ ${AV_LOCAL_ONLY:-0} != 1 ]]; then
  record production-html python3 scripts/production-audit.py
fi
if [[ ${1:-} == --install-browser-tools ]]; then
  record browser-tools npm install --prefix "$report/tools" --no-audit --no-fund playwright
  if [[ -x "$report/tools/node_modules/.bin/playwright" ]]; then
    record browser-runtimes "$report/tools/node_modules/.bin/playwright" install chromium firefox webkit
    export NODE_PATH="$report/tools/node_modules${NODE_PATH:+:$NODE_PATH}"
  fi
fi
if ! node -e 'require.resolve("playwright")' >/dev/null 2>&1; then
  printf 'Playwright unavailable. Use --install-browser-tools to provision it in the report directory.\n'
  exit 1
fi
if [[ ${AV_LOCAL_ONLY:-0} != 1 ]]; then
  record production-browser node scripts/production-browser.cjs "$report/production-browser.json"
fi

mkdir -p "$report/current" "$report/baseline" "$report/original"
record current-build bundle exec jekyll build --destination "$report/current/blog"
git archive 1d86b2b7177227dd62d409d023e4c6e9326e8378 | tar -x -C "$report/original"
record baseline-build env BUNDLE_GEMFILE="$repo/Gemfile" bundle exec jekyll build \
  --source "$report/original" --destination "$report/baseline/blog"
servers=()
trap 'for pid in "${servers[@]}"; do kill "$pid" 2>/dev/null || true; done' EXIT
for variant in current baseline; do
  python3 -u - "$report/$variant" >"$report/$variant-server.log" 2>&1 <<'PY' &
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import sys

with ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=sys.argv[1])) as server:
    print(server.server_port, flush=True)
    server.serve_forever()
PY
  servers+=("$!")
  for attempt in {1..30}; do
    [[ -s "$report/$variant-server.log" ]] && break
    sleep .1
  done
  port=$(head -n 1 "$report/$variant-server.log")
  if [[ ! "$port" =~ ^[0-9]+$ ]]; then
    printf '%s server unavailable\n' "$variant"
    status=1
    continue
  fi
  mode=()
  [[ "$variant" == baseline ]] && mode=(--baseline)
  record "$variant-browser" node scripts/browser-audit.cjs \
    "http://127.0.0.1:$port/blog/" "$report/$variant-browser" "${mode[@]}"
done
printf 'Reports: %s\n' "$report"
exit "$status"
