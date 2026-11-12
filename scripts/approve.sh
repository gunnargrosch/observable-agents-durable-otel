#!/usr/bin/env bash
#
# Complete the approval callback of a suspended step 02, 03, 06, 07 to 12 or 14 execution, the
# way a person approving a purchase would. Finds the newest running execution of
# the step's function, reads the callback ID from its history and sends the result.
#
# Usage: scripts/approve.sh [02|03|06|07|08|09|10|11|12|14] [--reject]    (default step: 02)
# Environment: AWS_PROFILE (default: your AWS CLI default), AWS_REGION (default: the region of your AWS CLI profile),
#              STACK (default observable-agents), EXECUTION_ARN to pick one execution

set -euo pipefail

STACK="${STACK:-observable-agents}"
source "$(cd "$(dirname "$0")" && pwd)/lib/region.sh"

step="02"
approved="true"
notes="Approved"
for arg in "$@"; do
  case "$arg" in
    02|03|06|07|08|09|10|11|12|14) step="$arg" ;;
    --reject) approved="false"; notes="Rejected" ;;
    *) echo "Usage: approve.sh [02|03|06|07|08|09|10|11|12|14] [--reject]" >&2; exit 1 ;;
  esac
done

case "$step" in
  02) suffix="02-callback" ;;
  03) suffix="03-replay-safe-logging" ;;
  06) suffix="06-agent-approval" ;;
  07) suffix="07-coordinator" ;;
  08) suffix="08-job-coordinator" ;;
  09) suffix="09-xray-coordinator" ;;
  10) suffix="10-otel-coordinator" ;;
  11) suffix="11-otel-invocation-coordinator" ;;
  12) suffix="12-otel-all-coordinator" ;;
  14) suffix="14-business-context-coordinator" ;;
esac
functionName="${STACK}-${suffix}"

executionArn="${EXECUTION_ARN:-$(aws lambda list-durable-executions-by-function \
  --function-name "$functionName" --statuses RUNNING --reverse-order --max-items 1 \
  --query 'DurableExecutions[0].DurableExecutionArn' --output text)}"

if [[ -z "$executionArn" || "$executionArn" == "None" ]]; then
  echo "No running execution of ${functionName}. Start one with scripts/run-step.sh ${step}." >&2
  exit 1
fi

# The callback exists once the function has reached waitForCallback. Wait for it.
callbackId=""
for _ in $(seq 1 120); do
  callbackId=$(aws lambda get-durable-execution-history --durable-execution-arn "$executionArn" --output json \
    | python3 -I -c "
import json, sys
def callback_id(event):
    details = event.get('CallbackStartedDetails') or {}
    return details.get('CallbackId', '')

events = json.load(sys.stdin).get('Events', [])
# waitForCallback runs in a context named after it. Step 08 has two (the job and the approval).
approval_contexts = {e.get('Id') for e in events if e.get('EventType') == 'ContextStarted' and e.get('Name') == 'approval'}
for event in events:
    if event.get('EventType') == 'CallbackStarted' and event.get('ParentId') in approval_contexts:
        print(callback_id(event))
        sys.exit(0)
print('')

")
  if [[ -n "$callbackId" ]]; then break; fi
  sleep 1
done

if [[ -z "$callbackId" ]]; then
  echo "The execution has not created its callback yet." >&2
  exit 1
fi

aws lambda send-durable-execution-callback-success \
  --callback-id "$callbackId" \
  --cli-binary-format raw-in-base64-out \
  --result "{\"approved\": ${approved}, \"notes\": \"${notes}\"}"

echo "Sent: approved=${approved}"
