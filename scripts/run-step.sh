#!/usr/bin/env bash
#
# Invoke one step's function, wait for the durable execution to finish and print
# the result. Usage: scripts/run-step.sh <step> [payload-file]
#
# Steps: 01 02 03 04 05 06 07 08 09 10 11 12 14   (07 also takes src/steps/07-split/request-laptop.json for a shorter run)
# Environment: AWS_PROFILE (default: your AWS CLI default), AWS_REGION (default: the region of your AWS CLI profile),
#              STACK (default observable-agents), VERBOSE=1 for the full execution JSON,
#              AUTO_APPROVE=1 to complete the approval callback of steps 02, 03, 06 and of a
#              coordinator started with a request-approval.json payload (requireApproval: true)

set -euo pipefail

STACK="${STACK:-observable-agents}"
source "$(cd "$(dirname "$0")" && pwd)/lib/region.sh"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

step="${1:?Usage: run-step.sh <step> [payload-file]}"

case "$step" in
  01) suffix="01-retry";                         payload="$ROOT/src/steps/01-retry/request.json" ;;
  02) suffix="02-callback";                      payload="$ROOT/src/steps/02-callback/request.json" ;;
  03) suffix="03-replay-safe-logging";           payload="$ROOT/src/steps/03-replay-safe-logging/request.json" ;;
  04) suffix="04-model-replay";                  payload="$ROOT/src/steps/04-model-replay/request.json" ;;
  05) suffix="05-agent";                         payload="$ROOT/src/steps/05-agent/request.json" ;;
  06) suffix="06-agent-approval";                payload="$ROOT/src/steps/06-agent-approval/request.json" ;;
  07) suffix="07-coordinator";                   payload="$ROOT/src/steps/07-split/request.json" ;;
  08) suffix="08-job-coordinator";               payload="$ROOT/src/steps/08-long-running-job/request.json" ;;
  09) suffix="09-xray-coordinator";              payload="$ROOT/src/steps/07-split/request.json" ;;
  10) suffix="10-otel-coordinator";              payload="$ROOT/src/steps/07-split/request.json" ;;
  11) suffix="11-otel-invocation-coordinator";   payload="$ROOT/src/steps/07-split/request.json" ;;
  12) suffix="12-otel-all-coordinator";          payload="$ROOT/src/steps/07-split/request.json" ;;
  14) suffix="14-business-context-coordinator";  payload="$ROOT/src/steps/14-business-context/request.json" ;;
  *) echo "Unknown step: $step (steps 13 and 15 are queries, see the README)" >&2; exit 1 ;;
esac



payload="${2:-$payload}"
functionName="${STACK}-${suffix}"
# The suffix keeps parallel runs of one step apart: the same name reuses the same execution.
executionName="step-${step}-$(date +%s)-${RANDOM}"

consoleBase="https://${AWS_REGION}.console.aws.amazon.com"
functionUrl="${consoleBase}/lambda/home?region=${AWS_REGION}#/functions/${functionName}?tab=durable"
logsUrl="${consoleBase}/cloudwatch/home?region=${AWS_REGION}#logsV2:log-groups/log-group/\$252Faws\$252Flambda\$252F${functionName}"
echo "Invoking ${functionName}:live with ${payload}"
executionArn=$(aws lambda invoke \
  --function-name "${functionName}:live" \
  --invocation-type Event \
  --durable-execution-name "$executionName" \
  --cli-binary-format raw-in-base64-out \
  --payload "fileb://${payload}" \
  --query DurableExecutionArn --output text \
  /dev/null)

# The name, not the ARN: the ARN contains the account ID, which should not be on a projector.
echo "Execution: ${executionName}"
# Printed now so the console can be opened while the execution runs or waits at an approval.
echo "Console:  ${functionUrl}"
echo "Logs:     ${logsUrl}"

# Steps 02, 03 and 06 suspend until a callback is completed, and so do the coordinators
# (07 to 12, 14) when the payload sets requireApproval (request-approval.json).
# AUTO_APPROVE=1 completes the callback for unattended runs (pre-run-all.sh). Otherwise run
# scripts/approve.sh in another terminal, with --reject to turn the purchase down.
needsApproval=0
if [[ "$step" == "02" || "$step" == "03" || "$step" == "06" ]]; then
  needsApproval=1
elif python3 -I -c "import json, sys; sys.exit(0 if json.load(open(sys.argv[1])).get('requireApproval') is True else 1)" "$payload"; then
  needsApproval=1
fi
if [[ "$needsApproval" == "1" ]]; then
  if [[ "${AUTO_APPROVE:-0}" == "1" ]]; then
    (sleep 8; EXECUTION_ARN="$executionArn" "$(dirname "$0")/approve.sh" "$step" >/dev/null) &
  elif [[ "${DEMO_MENU:-0}" != "1" ]]; then
    echo "Suspended at the approval callback. In another terminal: scripts/approve.sh ${step}  (--reject to reject)"
  fi
fi

[[ "${DEMO_MENU:-0}" == "1" ]] && echo "Waiting for the execution to finish..."
while true; do
  status=$(aws lambda get-durable-execution --durable-execution-arn "$executionArn" --query Status --output text)
  if [[ "$status" != "RUNNING" ]]; then break; fi
  [[ "${DEMO_MENU:-0}" == "1" ]] || printf '.'
  sleep 2
done
echo

execution=$(aws lambda get-durable-execution --durable-execution-arn "$executionArn" --output json)

if [[ "${VERBOSE:-0}" == "1" ]]; then
  echo "$execution"
else
  echo "$execution" | python3 -I -c "
import json, sys
from datetime import datetime
d = json.load(sys.stdin)
start = datetime.fromisoformat(d['StartTimestamp'])
end = datetime.fromisoformat(d['EndTimestamp']) if d.get('EndTimestamp') else None
print('Status:  ', d['Status'], f'({(end - start).total_seconds():.1f} s)' if end else '')
result = d.get('Result')
if result:
    try:
        parsed = json.loads(result)
        if isinstance(parsed, dict) and 'recommendation' in parsed:
            parsed['recommendation'] = parsed['recommendation'][:120] + '...'
        print('Result:  ', json.dumps(parsed, indent=2))
    except ValueError:
        print('Result:  ', result)
if d.get('Error'):
    print('Error:   ', json.dumps(d['Error']))
"
fi

# Only the functions with tracing on produce a trace. The others still get a trace ID
# from Lambda, but nothing is recorded under it, so no link is printed for them.
case "$step" in
  03|08|09|10|11|12|14) traced=1 ;;
  *) traced=0 ;;
esac

traceRoot=""
if [[ "$traced" == "1" ]]; then
traceRoot=$(echo "$execution" | python3 -I -c "
import json, re, sys
header = json.load(sys.stdin).get('TraceHeader', {}).get('XAmznTraceId', '')
match = re.search(r'Root=(1-[0-9a-f]{8}-[0-9a-f]{24})', header)
print(match.group(1) if match else '')
")
fi
# Console and Logs were printed above, so only the trace is new here.
if [[ -n "$traceRoot" ]]; then
  echo
  echo "Trace:    ${consoleBase}/cloudwatch/home?region=${AWS_REGION}#xray:traces/${traceRoot}"
  echo "Trace ID: ${traceRoot#1-}" | sed 's/-//'
  echo "X-Ray ID: ${traceRoot}"
fi
