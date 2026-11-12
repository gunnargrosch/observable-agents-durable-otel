#!/usr/bin/env bash
#
# Interactive menu on top of the other scripts: pick a step, pick or edit the
# request, run it, answer the approval, run a query, seed the fleet.
#
# Usage: scripts/demo.sh
# Environment: AWS_PROFILE, AWS_REGION, STACK as for the other scripts, EDITOR for
#              editing a request (default vi). Edited requests are saved in .demo/.
#
# Plain bash 3.2, so it runs on a stock macOS shell.

set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPTS="$ROOT/scripts"
export DEMO_MENU=1   # run-step.sh leaves the approval prompt and progress to this menu
source "$(cd "$(dirname "$0")" && pwd)/lib/region.sh"
mkdir -p "$ROOT/.demo"

bold() { printf '\033[1m%s\033[0m\n' "$1"; }

# Folder with the request files of a step.
requestDirectory() {
  case "$1" in
    01) echo "01-retry" ;;
    02) echo "02-callback" ;;
    03) echo "03-replay-safe-logging" ;;
    04) echo "04-model-replay" ;;
    05) echo "05-agent" ;;
    06) echo "06-agent-approval" ;;
    07|09|10|11|12) echo "07-split" ;;
    08) echo "08-long-running-job" ;;
    14) echo "14-business-context" ;;
  esac
}

# A step suspends at an approval when it always has one (02, 03, 06) or the request says so.
needsApproval() {
  local step="$1" payload="$2"
  if [[ "$step" == "02" || "$step" == "03" || "$step" == "06" ]]; then return 0; fi
  python3 -I -c "import json, sys; sys.exit(0 if json.load(open(sys.argv[1])).get('requireApproval') is True else 1)" "$payload"
}

showMenu() {
  bold "COM326 demo (stack ${STACK:-observable-agents}, region ${AWS_REGION})"
  cat <<'EOF'
  01 retry                         08 long-running job
  02 callback (approval)           09 X-Ray tracing
  03 replay-safe logging           10 OpenTelemetry, execution mode
  04 model replay                  11 OpenTelemetry, invocation mode
  05 agent                         12 OpenTelemetry, every function
  06 agent plus approval           13 span analysis (queries)
  07 coordinator and specialists   14 business context
                                   15 investigation (queries)
  f fleet queries (step 14)   j job queries (step 08)
  s seed the fleet            q quit
EOF
}

# Choose a request file for a step. Sets $payload.
chooseRequest() {
  local step="$1" directory files file choice index answer
  directory="$ROOT/src/steps/$(requestDirectory "$step")"
  files=()
  for file in "$directory"/request*.json; do files+=("$file"); done

  echo
  bold "Request for step $step"
  local edit=0
  if (( ${#files[@]} == 1 )); then
    choice=1
    printf '  Enter to run %s, e to edit it first: ' "$(basename "${files[0]}")"
    read -r answer
    [[ "$answer" == "e" ]] && edit=1
  else
    index=1
    for file in "${files[@]}"; do
      printf '  %d  %s\n' "$index" "$(basename "$file")"
      index=$((index + 1))
    done
    printf '  Enter = 1, a number to pick one, add e to edit it first (for example 2e): '
    read -r choice
    if [[ "$choice" == *e ]]; then edit=1; choice="${choice%e}"; fi
    [[ -z "$choice" ]] && choice=1
    if ! [[ "$choice" =~ ^[0-9]+$ ]] || (( choice < 1 || choice > ${#files[@]} )); then
      echo "Not a choice, using 1."
      choice=1
    fi
  fi
  payload="${files[$((choice - 1))]}"

  if (( edit )); then
    local edited="$ROOT/.demo/request-${step}-edited.json"
    cp "$payload" "$edited"
    while true; do
      ${EDITOR:-vi} "$edited"
      if python3 -I -c "import json, sys; json.load(open(sys.argv[1]))" "$edited" 2>/dev/null; then break; fi
      printf 'That is not valid JSON. Edit again? [Y/n] '
      read -r again
      if [[ "$again" == "n" ]]; then edited="$payload"; break; fi
    done
    payload="$edited"
  fi
  echo "Using $payload"
  cat "$payload"
}

runStep() {
  local step="$1" payload answer
  chooseRequest "$step"

  if needsApproval "$step" "$payload"; then
    "$SCRIPTS/run-step.sh" "$step" "$payload" &
    local runPid=$!
    sleep 4
    echo
    printf 'Approval: [a]pprove, [r]eject, [w]ait and do it yourself in another terminal: '
    read -r answer
    case "$answer" in
      a|A|"") "$SCRIPTS/approve.sh" "$step" ;;
      r|R)    "$SCRIPTS/approve.sh" "$step" --reject ;;
      *)      echo "Waiting. Run: scripts/approve.sh ${step} [--reject]" ;;
    esac
    wait "$runPid"
  else
    "$SCRIPTS/run-step.sh" "$step" "$payload"
  fi
}

runQuery() {
  local directory="$1" files file choice index parameters key value arguments
  files=()
  for file in "$ROOT"/queries/$directory/*.logsinsights; do files+=("$file"); done
  echo
  index=1
  for file in "${files[@]}"; do
    printf '  %d  %s\n' "$index" "$(basename "$file")"
    index=$((index + 1))
  done
  printf 'Query number (Enter to go back): '
  read -r choice
  [[ -z "$choice" ]] && return
  if ! [[ "$choice" =~ ^[0-9]+$ ]] || (( choice < 1 || choice > ${#files[@]} )); then echo "Not a choice."; return; fi
  file="${files[$((choice - 1))]}"

  # Every $NAME in the query is a parameter, for example TRACE_IDS or EXECUTION_ARN.
  arguments=()
  parameters=$(grep -v '^#' "$file" | grep -oE '\$[A-Z_]+' | sort -u | tr -d '$')
  for key in $parameters; do
    printf '%s: ' "$key"
    read -r value
    arguments+=("$key=$value")
  done
  printf 'Minutes to look back [120]: '
  read -r value
  MINUTES="${value:-120}" "$SCRIPTS/run-query.sh" "$file" ${arguments[@]+"${arguments[@]}"}
}

seedFleet() {
  local count mode
  printf 'How many executions [200]: '
  read -r count
  printf 'Mode: [n]ormal, [i]ncident (risk assessment fails), [j]obs (used cars run the job): '
  read -r mode
  case "$mode" in
    i|I) npx tsx "$SCRIPTS/seed-fleet.ts" --count "${count:-60}" --incident ;;
    j|J) npx tsx "$SCRIPTS/seed-fleet.ts" --count "${count:-80}" --with-jobs ;;
    *)   npx tsx "$SCRIPTS/seed-fleet.ts" --count "${count:-200}" --concurrency 12 ;;
  esac
}

while true; do
  echo
  showMenu
  printf 'Choose: '
  read -r selection || exit 0
  case "$selection" in
    01|02|03|04|05|06|07|08|09|10|11|12|14) runStep "$selection" ;;
    13) runQuery "13-analysis" ;;
    15) runQuery "15-investigation" ;;
    f|F) runQuery "14-fleet" ;;
    j|J) runQuery "08-jobs" ;;
    s|S) seedFleet ;;
    q|Q) exit 0 ;;
    "") ;;
    *) echo "Unknown choice: $selection" ;;
  esac
done
