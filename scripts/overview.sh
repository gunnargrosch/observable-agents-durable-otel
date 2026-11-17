#!/usr/bin/env bash
#
# Collect the runs saved by pre-run-all.sh (.demo/step-NN.txt) into one page of links,
# .demo/overview.md: per step the execution, its status, and links to the function's
# durable executions tab, its log group and the trace.
#
# Usage: scripts/overview.sh   (pre-run-all.sh runs it at the end)
#
# The Lambda console has no documented link to one durable execution, so the
# "Executions" link opens the function's durable executions tab: click the execution
# name shown in the same row.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
out="$ROOT/.demo/overview.md"
shopt -s nullglob
files=("$ROOT"/.demo/step-[0-9][0-9].txt)
if [[ ${#files[@]} -eq 0 ]]; then
  echo "No runs in .demo/. Run scripts/pre-run-all.sh first." >&2
  exit 1
fi

field() { grep -m1 "^$1" "$2" | sed -E "s/^$1 *//" || true; }
link() { [[ -n "$2" ]] && echo "[$1]($2)" || echo "-"; }

{
  echo "# Pre-run overview"
  echo
  echo "Generated $(date '+%Y-%m-%d %H:%M') from \`.demo/step-NN.txt\`. Durable executions are kept for 7 days."
  echo
  echo "| Step | Function | Request | Status | Execution | Executions | Logs | Trace |"
  echo "|---|---|---|---|---|---|---|---|"
  for file in "${files[@]}"; do
    step="$(basename "$file" .txt)"; step="${step#step-}"
    invoking="$(field 'Invoking' "$file")"            # "<function>:live with <payload path>"
    function="${invoking%%:live*}"
    request="$(basename "${invoking##* with }")"
    status="$(field 'Status:' "$file")"
    echo "| $step | \`${function:--}\` | \`${request:--}\` | ${status:-NO RESULT} | \`$(field 'Execution:' "$file")\` | $(link open "$(field 'Console:' "$file")") | $(link open "$(field 'Logs:' "$file")") | $(link open "$(field 'Trace:' "$file")") |"
  done
} > "$out"

echo "Wrote $out"
