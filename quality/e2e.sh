#!/usr/bin/env bash
# End to end on the quality stack, the way a self-hosting user works: the
# CLI deploys a workspace, a flow runs in a real run container
# against the fake model, and its result comes back through the API.
#
#   bash quality/stack.sh up && bash quality/e2e.sh
#
set -euo pipefail
QUALITY_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091
. "$QUALITY_DIR/.state/env"
WS=${QUALITY_WS:-quality-load}
fails=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
api() { local p=$1; shift; curl -sS -H "authorization: Bearer $QUALITY_TOKEN" -H "content-type: application/json" "$QUALITY_URL/v1/$p" "$@"; }

# 1. The CLI checks and deploys the workspace.
bash "$QUALITY_DIR/cli.sh" check /fixtures/hello >/dev/null && ok "foldrun check passes on the fixture" || bad "foldrun check"
bash "$QUALITY_DIR/cli.sh" deploy /fixtures/hello --to "$WS" --yes >/dev/null && ok "foldrun deploy lands the workspace" || bad "foldrun deploy"
api "projects/$WS/flows" | grep -q '"hello"' && ok "the deployed flow is listed" || bad "flow not listed after deploy"

# 2. A run, end to end, waited on.
body=$(api "projects/$WS/flows/hello/run?wait=true&timeout=300" -X POST -H "idempotency-key: quality-e2e-$(date +%s)" -d '{}' -w '\n%{http_code}')
code=${body##*$'\n'}
json=${body%$'\n'*}
[ "$code" = 200 ] && ok "the run finished (HTTP 200)" || bad "the run: HTTP $code: ${json:0:400}"
printf '%s' "$json" | grep -q "QUALITY-OK" && ok "the step's answer came from the model through the run container" || bad "no model answer in the result: ${json:0:400}"
run=$(printf '%s' "$json" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("runId") or (d.get("run") or {}).get("id") or "")' 2>/dev/null || true)

# 3. The record says the same.
if [ -n "$run" ]; then
  rec=$(api "projects/$WS/runs/$run")
  printf '%s' "$rec" | python3 -c 'import sys,json; d=json.load(sys.stdin); r=d.get("run",d); sys.exit(0 if r.get("status")=="completed" else 1)' \
    && ok "the run record is completed" || bad "run record: ${rec:0:300}"
else
  bad "no run id in the answer"
fi

# 4. The workspace goes away cleanly — last, when nothing else needs it.
if [ "${QUALITY_DELETE:-0}" = 1 ]; then
  api "projects/$WS" -X DELETE -o /dev/null -w '%{http_code}' | grep -qE '^20' && ok "the workspace deletes" || bad "workspace delete"
fi

[ "$fails" = 0 ] && echo "e2e: all ok" || { echo "e2e: $fails failed"; exit 1; }
