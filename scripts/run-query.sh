#!/usr/bin/env bash
#
# Run a Logs Insights query file and print the result as a table.
# Usage: scripts/run-query.sh <query-file> [KEY=value ...]
#
# The first lines of a query file name its log groups:
#   # Log group: aws/spans
#   # Log groups: /aws/lambda/{stack}-14-business-context-coordinator, ...
# {stack} is replaced with the stack name. $KEY in the query is replaced by the
# KEY=value arguments, for example TRACE_IDS or EXECUTION_ARN.
#
# Environment: AWS_PROFILE (default: your AWS CLI default), AWS_REGION (default: the region of your AWS CLI profile),
#              STACK (default observable-agents), MINUTES (default 120)

set -euo pipefail

STACK="${STACK:-observable-agents}"
source "$(cd "$(dirname "$0")" && pwd)/lib/region.sh"
MINUTES="${MINUTES:-120}"

file="${1:?Usage: run-query.sh <query-file> [KEY=value ...]}"
shift

query="$(grep -v '^# Log group' "$file")"
groupsLine="$(grep -E '^# Log groups?:' "$file" | head -1 | sed -E 's/^# Log groups?: *//')"
groups="${groupsLine//\{stack\}/$STACK}"

for argument in "$@"; do
  key="${argument%%=*}"
  value="${argument#*=}"
  # An empty value would turn a filter like `@message like "$TRACE_ID"` into match-everything.
  if [[ -z "$value" ]]; then echo "run-query.sh: $key is empty" >&2; exit 1; fi
  query="${query//\$$key/$value}"
done
if missing=$(grep -o '\$[A-Z_][A-Z_]*' <<< "$query" | sort -u | tr '\n' ' ') && [[ -n "$missing" ]]; then
  echo "run-query.sh: no value for $missing" >&2; exit 1
fi

IFS=',' read -r -a groupArray <<< "$groups"
trimmedGroups=()
for group in "${groupArray[@]}"; do trimmedGroups+=("$(echo "$group" | xargs)"); done

queryId=$(aws logs start-query \
  --log-group-names "${trimmedGroups[@]}" \
  --start-time $(( $(date +%s) - MINUTES * 60 )) \
  --end-time $(( $(date +%s) + 60 )) \
  --query-string "$query" \
  --query queryId --output text)

for _ in $(seq 1 90); do
  status=$(aws logs get-query-results --query-id "$queryId" --query status --output text)
  case "$status" in Complete|Failed|Cancelled) break ;; esac
  sleep 2
done

aws logs get-query-results --query-id "$queryId" --output json | python3 -I -c "
import json, sys
data = json.load(sys.stdin)
print('status:', data['status'], '| rows:', len(data['results']), '| scanned records:', int(data['statistics']['recordsScanned']))
rows = [{f['field']: f['value'] for f in row if f['field'] != '@ptr'} for row in data['results']]
if not rows: sys.exit()
columns = list(dict.fromkeys(key for row in rows for key in row))
widths = {c: min(220, max(len(c), *(len(str(r.get(c, ''))) for r in rows))) for c in columns}
print('  '.join(c.ljust(widths[c]) for c in columns))
for row in rows:
    print('  '.join(str(row.get(c, ''))[:widths[c]].ljust(widths[c]) for c in columns))
"
