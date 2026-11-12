# Investigation: from alarm to correlated logs

The `observable-agents-failed-purchase-executions` alarm fires. Four queries get you from the alarm to the log lines of one failed execution. Run them with `scripts/run-query.sh`, or paste the query into the CloudWatch Logs Insights console and select the log group named in the first comment line of the file.

To reproduce the incident:

```bash
npx tsx scripts/seed-fleet.ts --count 60 --concurrency 12 --incident
```

## 1. Which purchases are failing

`queries/14-fleet/03-failed-executions-by-error.logsinsights` on the telemetry log group.

```text
error.name                   input.category   input.valueBand  failed  largestPurchaseUsd
RiskAssessmentRequiredError  used-car         5k-20k           5       17534
RiskAssessmentRequiredError  equipment-lease  over-20k         5       59370
```

Every failure is `RiskAssessmentRequiredError` on purchases above $10,000. The business dimensions come from the telemetry record's input, so no trace is needed to see this.

`queries/14-fleet/02-failing-agents.logsinsights` shows which specialist agents are failing across the fleet, by value band, for executions that degraded but completed.

## 2. Pick a failed execution

`queries/15-investigation/01-recent-failures.logsinsights` lists the latest failures with the execution ARN, the error and the purchase.

## 3. Find its trace

`queries/15-investigation/02-trace-for-execution.logsinsights` on `aws/spans`. The `Workflow` span carries the execution ARN.

```bash
./scripts/run-query.sh queries/15-investigation/02-trace-for-execution.logsinsights EXECUTION_ARN=<arn>
```

Open that trace ID in CloudWatch (Application Signals, Transaction Search). One trace spans every invocation of the execution: the coordinator, its `plan`, `specialists` and `synthesize` operations, the five specialists, and the model calls.

## 4. Read the log lines

`queries/15-investigation/03-logs-for-trace.logsinsights` searches the coordinator's and the specialists' log groups for the trace ID.

```bash
./scripts/run-query.sh queries/15-investigation/03-logs-for-trace.logsinsights TRACE_ID=<traceId>
```

For a failed `used-car` purchase above $10,000 this returns the coordinator's `purchase_received` and `plan_created`, each specialist's request, the risk assessment specialist's error, the coordinator's `specialist_failed` warning and its `risk_assessment_required` error. Replays do not repeat any of them, because the coordinator logs through `context.logger`.
