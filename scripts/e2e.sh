#!/usr/bin/env bash
# End-to-end run in Dev/Test (used by CI job "e2e"): starts api, worker and web against an already
# migrated and seeded database plus Keycloak and Mailpit, runs the browser smoke test, stops everything.
# Synthetic data only. Usage: scripts/e2e.sh [screenshot dir]
set -euo pipefail
out="${1:-e2e-shots}"
logs="${E2E_LOGS:-e2e-logs}"
mkdir -p "$out" "$logs"
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT
# Key-encryption key for connector secrets: a fresh random Dev/Test key per run, never a real one.
export INTEGRATION_KEK="${INTEGRATION_KEK:-$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))")}"

AI_PROVIDER=recorded npm run -s api > "$logs/api.log" 2>&1 & pids+=($!)
METRICS_PORT=${METRICS_PORT:-9464} npm run -s worker > "$logs/worker.log" 2>&1 & pids+=($!)
npm run -s web -- --strictPort > "$logs/web.log" 2>&1 & pids+=($!)

wait_for() { for _ in $(seq 1 60); do curl -fsS -o /dev/null "$1" 2>/dev/null && return 0; sleep 1; done; echo "timeout waiting for $1" >&2; return 1; }
wait_for http://127.0.0.1:5173/
wait_for http://127.0.0.1:${METRICS_PORT:-9464}/health
for _ in $(seq 1 60); do code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/me || true); [ "$code" = 401 ] && break; sleep 1; done

npx tsx scripts/ui-smoke.ts "$out"
npx tsx scripts/screens-gate-e2e.ts "$out"
npx tsx scripts/scenarios-e2e.ts "$out"
npx tsx scripts/designer-e2e.ts "$out"
npx tsx scripts/data-e2e.ts "$out"
npx tsx scripts/mapping-e2e.ts "$out"
npx tsx scripts/integration-e2e.ts "$out"
npx tsx scripts/phase4-gate-e2e.ts "$out"
npx tsx scripts/impact-e2e.ts "$out"
npx tsx scripts/release-e2e.ts "$out"
npx tsx scripts/sim-e2e.ts "$out"
npx tsx scripts/ai-e2e.ts "$out"
npx tsx scripts/phase5-gate-e2e.ts "$out"
npx tsx scripts/ops-e2e.ts "$out"
npx tsx scripts/org-unit-e2e.ts "$out"
npx tsx scripts/teams-admin-e2e.ts "$out"
npx tsx scripts/annotate-mobile-e2e.ts "$out"
npx tsx scripts/dr-drill.ts
