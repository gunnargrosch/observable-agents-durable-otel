#!/usr/bin/env bash
#
# Show what differs between two functions in template.yaml.
# Usage: scripts/diff-fn.sh <FunctionLogicalId> <FunctionLogicalId>
# Example: scripts/diff-fn.sh Fn07Coordinator Fn10Coordinator

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
first="${1:?Usage: diff-fn.sh <FnId> <FnId>}"
second="${2:?Usage: diff-fn.sh <FnId> <FnId>}"

block() {
  # From "  FnId:" to the function's Metadata line.
  awk -v id="  $1:" '$0 == id {on=1} on && /^    Metadata:/ {exit} on {print}' "$ROOT/template.yaml"
}

diff -u --label "$first" --label "$second" <(block "$first") <(block "$second") || true
