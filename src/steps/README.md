# Step index

Steps are numbered in the order of the live session. Most have their own folder here. Steps 07 and 09 to 12 run the same code from `07-split` and differ only in `template.yaml` (tracing, the ADOT layer and `OTEL_PLUGIN`), and steps 13 and 15 are Logs Insights queries with no function.

| Step | Code | Lambda function (stack `observable-agents`) |
|---|---|---|
| 01 | `01-retry` | `01-retry` |
| 02 | `02-callback` | `02-callback` |
| 03 | `03-replay-safe-logging` | `03-replay-safe-logging` |
| 04 | `04-model-replay` | `04-model-replay` |
| 05 | `05-agent` | `05-agent` |
| 06 | `06-agent-approval` | `06-agent-approval` |
| 07 | `07-split` | `07-coordinator` |
| 08 | `08-long-running-job` | `08-job-coordinator`, `08-report-job` |
| 09 | `07-split` | `09-xray-coordinator` |
| 10 | `07-split` | `10-otel-coordinator` |
| 11 | `07-split` | `11-otel-invocation-coordinator` |
| 12 | `07-split` | `12-otel-all-coordinator` |
| 13 | `../../queries/13-analysis` | none |
| 14 | `14-business-context` | `14-business-context-coordinator` |
| 15 | `../../queries/15-investigation` | none |

To see what a step changed, diff the folders: `scripts/diff-fn.sh Fn07Coordinator Fn10Coordinator` compares two functions in the template, and `diff -ru src/steps/06-agent-approval src/steps/07-split` compares two steps.
