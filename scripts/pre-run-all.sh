#!/usr/bin/env bash
#
# Prepare the live session: run every step once so there are executions and traces
# to open in the console, then seed the fleet. Run it the day before and again a few
# hours before, because durable executions are kept for 7 days and Logs Insights can
# lag on fresh data.
#
# Usage: scripts/pre-run-all.sh
# Output: a summary table, and the full output of each run in .demo/

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$(cd "$(dirname "$0")" && pwd)/lib/region.sh"
out="$ROOT/.demo"
mkdir -p "$out"

runBatch() {
  for step in "$@"; do
    # Step 08 uses the mock request so the run is about a minute, as in the live script.
    payload=()
    if [[ "$step" == "08" ]]; then payload=("$ROOT/src/steps/08-long-running-job/request-mock.json"); fi
    AUTO_APPROVE=1 "$ROOT/scripts/run-step.sh" "$step" ${payload[@]+"${payload[@]}"} > "$out/step-$step.txt" 2>&1 &
  done
  wait
}

echo "Quick steps: 01 02 03 04 05 06"
runBatch 01 02 03 04 05 06
echo "Coordinators, first wave: 07 08 09 10"
runBatch 07 08 09 10
echo "Coordinators, second wave: 11 12 14"
runBatch 11 12 14

echo
printf '%-6s %-30s %s\n' STEP STATUS "TRACE ID"
for step in 01 02 03 04 05 06 07 08 09 10 11 12 14; do
  status=$(grep -m1 '^Status:' "$out/step-$step.txt" | sed 's/Status: *//' || true)
  trace=$(grep -m1 '^Trace ID:' "$out/step-$step.txt" | sed 's/Trace ID: *//' || true)
  printf '%-6s %-30s %s\n' "$step" "${status:-NO RESULT}" "${trace:--}"
done

echo
echo "Seeding the fleet (mock runs, about 3 minutes to finish)"
cd "$ROOT"
npx tsx scripts/seed-fleet.ts --count 150 --concurrency 12 --seed 2026 | tail -3
npx tsx scripts/seed-fleet.ts --count 40 --concurrency 12 --with-jobs --seed 11 | tail -3
echo "Done. Executions finish within a few minutes of the last seed."
