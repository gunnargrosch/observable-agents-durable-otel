# Observable agents with Lambda durable functions and OpenTelemetry

Demo for AWS re:Invent 2026, session COM326 (Gunnar Grosch and Raphael Manke).

An AI agent that runs as a long workflow across many Lambda invocations is hard to observe. A replay repeats your log lines, and one purchase produces telemetry from six Lambda functions. This repo builds a multi-agent purchasing coordinator on AWS Lambda durable functions one step at a time, then makes it observable. You get one trace across all invocations, replay-safe logs, fleet-wide queries with business context, and an investigation that goes from a CloudWatch alarm to the matching log lines.

The steps follow the order of the live session. It starts with durable basics and replay-safe logging, then adds agents and the approval, the full coordinator and the long-running job. Tracing, fleet queries with business context and the alarm come last. The coordinator and specialists in step 07 come from [durable-multi-agent-purchasing](https://github.com/gunnargrosch/durable-multi-agent-purchasing).

## Steps

Every step has its own folder under `src/steps/`, so `diff -ru src/steps/06-agent-approval src/steps/07-split` shows what changed. All steps deploy in one stack and can be run at any time.

| Step | Folder | What it shows |
|---|---|---|
| 01 | `01-retry` | Two durable steps. The second fails once and is retried. Replay runs the handler again but not the finished step |
| 02 | `02-callback` | Step 01 plus `waitForCallback`. The function suspends until `scripts/approve.sh` completes the callback, the way a person approving a purchase would. Compare the wall clock with the billed durations |
| 03 | `03-replay-safe-logging` | The step 02 handler with the OpenTelemetry plugin on. `console.log` against `context.logger` across replays, one trace across the invocations, trace IDs in the logs |
| 04 | `04-model-replay` | Two Bedrock calls. After the retry, the first call is replayed from its checkpoint, not made again. Traced, and logged with `context.logger` |
| 05 | `05-agent` | A Strands agent with one tool inside a single durable step. Traced: the agent's model calls with their token counts, and its tool calls |
| 06 | `06-agent-approval` | Step 05 plus the approval callback from step 02. An agent, a human decision, a result. Traced |
| 07 | `07-split` | Planner, five specialists each in its own Lambda function with its own IAM role, parallel invokes, synthesize, approval. Every function traced: the coordinator with the OpenTelemetry plugin, the specialists with the layer. The full run is a used 2020 Honda Civic with all five specialists (`request-laptop.json` is a shorter run) |
| 08 | `08-long-running-job` | A job the coordinator waits for. Heartbeats, callback success and failure, a heartbeat timeout, and the job's span inside the execution's trace |
| 11 | `07-split` | The full picture in the step 08 trace, then the step 07 setup in invocation mode, calling the step 07 specialists |
| 13 | `queries/13-analysis` | Span analysis with Logs Insights on `aws/spans` (no function) |
| 14 | `14-business-context` | Purchase category and value in every execution record. `mock` and fault injection. Fleet queries in `queries/14-fleet` |
| 15 | `queries/15-investigation` | Alarm, then fleet query, then trace, then correlated logs |

[src/steps/README.md](src/steps/README.md) maps every step to its folder and function. Steps 07 and 11 run the same code from `07-split`. What differs is `template.yaml`: the `OTEL_PLUGIN` environment variable that selects the plugin mode. Steps 09, 10 and 12 were removed, and their numbers are unused.

## Deploy

You need Node 24, the AWS SAM CLI and an AWS account with Bedrock access to the models below. CloudWatch Transaction Search must be on for the traced steps and for steps 13 and 15 (it writes spans to the `aws/spans` log group).

```bash
npm install
npm run template     # regenerates template.yaml from scripts/generate-template.mjs
npm run build -- --cached --parallel   # sam build, with the repo's esbuild on the PATH
sam deploy --stack-name observable-agents \
  --resolve-s3 --capabilities CAPABILITY_IAM
```

`sam deploy` uses the region of your AWS CLI profile. Add `--region <region>` to choose another, and use a region where you have Bedrock access to the models. To use a named AWS profile, set `AWS_PROFILE` (the AWS CLI and SAM CLI both read it) or add `--profile <name>` to the `sam` commands. If you use SSO, run `aws sso login --profile <name>` first.

Model IDs are set in `MODELS` at the top of `scripts/generate-template.mjs`. Sonnet 5.5 runs the coordinators and the risk assessment specialist, and Haiku 5.5 runs the other specialists and steps 04, 05 and 06. To change one, edit it there or set `COORDINATOR_MODEL`, `SPECIALIST_MODEL` or `ADVANCED_SPECIALIST_MODEL` when you run `npm run template`, then build and deploy. They are written into the template text on purpose, not passed as stack parameters (see [Versions](#versions-and-durable-executions)). The `global.` inference profile prefix is added by the template.

The traced steps use the AWS Lambda Layer for OpenTelemetry (`AWSOpenTelemetryDistroJs`, wrapper `/opt/otel-instrument`, Application Signals off). `ADOT_LAYER=classic npm run template` switches back to the classic ADOT Node.js layer (wrapper `/opt/otel-handler`). Don't use the classic layer for the talk: its collector exports X-Ray segments, so most spans in `aws/spans` lose their resource attributes (`service.name`, `faas.name` and `cloud.region`), and the queries that group by function undercount. In a test with the same step, 6 of 22 spans had `service.name` on the classic layer and 20 of 22 on the distro layer. The distro layer is also smaller (2.6 MB against 16 MB). Without a cap, it lost spans with real model calls. The error is `send EMSGSIZE` from the X-Ray daemon address, and the cause appears to be a span with a very large attribute (the agent's prompts and answers) going over the size of one UDP datagram. The batch that was dropped held the last invocation's spans, `Workflow` among them. The template therefore sets `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT=2048`, and three of three runs were complete with it. Add `APP_SIGNALS=on` to `npm run template` to turn Application Signals on. The generator then adds the managed policy `CloudWatchLambdaApplicationSignalsExecutionRolePolicy` and drops the switch that disables it. In a test it added service metrics per function (`Error`, `Fault`, `Latency`, `Throttle`) and, for Bedrock calls, `InputTokens` and `OutputTokens` per model, all counted per Lambda invocation. It did not change the dropped-spans problem, so the attribute cap stays in both modes.

`template.yaml` is generated. About 40 functions differ in a few lines each, so edit `scripts/generate-template.mjs` and run `npm run template`.

## Run a step

`./scripts/demo.sh` is a menu over the scripts below. Pick a step, pick or edit its request, approve or reject at the approval, run a query or seed the fleet. Edited requests are saved in `.demo/`.

```bash
./scripts/run-step.sh 01        # invoke, wait for the durable execution, print the result
./scripts/run-step.sh 02        # suspends at the approval callback
./scripts/approve.sh 02         # in another terminal: complete the callback (--reject to reject, 03 for step 03)
./scripts/run-step.sh 07        # a coordinator with every function traced
./scripts/run-step.sh 07 src/steps/07-split/request-approval.json   # coordinators ask for approval when requireApproval is true
./scripts/approve.sh 07 --reject                                    # in another terminal: the purchase comes back as status: rejected
./scripts/run-step.sh 14 src/steps/14-business-context/request-mock.json
```

Steps 02, 03 and 06 always suspend at the approval. Steps 07, 08, 11 and 14 do it when the request sets `requireApproval: true`. Use `request-approval.json` in `07-split`, `08-long-running-job` or `14-business-context`. `approve.sh` takes the same step number as `run-step.sh`. A rejection ends the execution with `status: rejected` (step 02: `finished: rejected`) and keeps the recommendation or agent answer.

`run-step.sh` prints a console link to the function's durable executions tab, a link to its CloudWatch log group and, for the steps with tracing on (every step from 03), a link to the trace. Steps 01 and 02 are not traced, so they have none.

The scripts use your default AWS CLI credentials, the region of your AWS CLI profile and stack `observable-agents`. To use a named profile, another region or another stack, set the variables for the run or export them once:

```bash
AWS_PROFILE=my-profile ./scripts/demo.sh
export AWS_PROFILE=my-profile AWS_REGION=eu-west-1 STACK=observable-agents
```

`demo.sh`, `run-step.sh`, `approve.sh`, `run-query.sh`, `pre-run-all.sh` and `seed-fleet.ts` all read `AWS_PROFILE`, `AWS_REGION` and `STACK`.

## Long-running job (step 08)

A used car purchase can ask for a vehicle history report, a job that would take an hour for real. The step 08 coordinator starts it and suspends in `waitForCallback` with a 2 hour timeout and a heartbeat timeout. The job heartbeats while it works and then completes or fails the callback. The traceparent travels with the callback ID, so the job's span lands inside the execution's trace. The tree is `Workflow`, then the `vehicle-history-report` wait, then the submitter that started the job (milliseconds of compute), with the job's own `report-job` span as its child.

The job is a Lambda function (`report-job`), so no container is needed. A job that really runs for an hour would be a container task started from the same place, and the callback code is identical. A Lambda function stops at 15 minutes, so the demo pads the run to a minute or so (`job.durationSeconds`).

```bash
./scripts/run-step.sh 08 src/steps/08-long-running-job/request-mock.json       # the job succeeds
./scripts/run-step.sh 08 src/steps/08-long-running-job/request-job-fails.json  # the job fails the callback
./scripts/run-step.sh 08 src/steps/08-long-running-job/request-job-dies.json   # no callback: the heartbeat timeout ends the wait
npx tsx scripts/seed-fleet.ts --count 80 --with-jobs                            # used cars in a fleet also run the job
```

If the report doesn't arrive, the workflow degrades and completes without it. The output carries `job.status` (`completed`, `failed` or `timed-out`) and the telemetry record keeps it, so the fleet queries in `queries/08-jobs` can count them.

## Versions and durable executions

Durable functions have to be invoked with a qualified ARN, which means a version, an alias or `$LATEST`. Here every durable function has a `live` alias, and `run-step.sh` and the seed script invoke `<function>:live`.

- An execution is pinned to the version that started it. Moving the alias, or deploying new code, only affects executions that start afterwards. A running execution finishes on its starting version, however many versions are published meanwhile.
- `$LATEST` is the exception. Avoid it outside prototyping, because an execution can replay wrongly if the code changes while it runs.
- Don't rename a step or change its behavior while old executions can still resume. Replay compares the code against saved progress.
- The telemetry record has `functionQualifier`, so you can see which version ran an execution. During a deploy two versions can be running at once. `queries/14-fleet/06-failures-by-version.logsinsights` counts executions and failures per version.

SAM only publishes a new version when it sees a change in the template text. Two settings matter here:

- `AutoPublishAliasAllProperties: true` is set on every durable function, so a change to any function property (an environment variable, memory, timeout) publishes a new version. Without it, only code changes do, and the alias keeps pointing at the old configuration while `$LATEST` updates.
- It does not see a parameter value that changes at deploy time ([SAM issue 1640](https://github.com/aws/serverless-application-model/issues/1640)). That is why the model IDs are in the template text and not in stack parameters. A parameter change would update `$LATEST` and leave the `live` alias on the old model.

Lambda refuses to publish a version when nothing in the function configuration changed since the last one ("A version for this Lambda function exists"). A deploy that changes SAM's version hash without a real configuration change fails and rolls back.

## Business context, mock runs and the alarm

Step 14's coordinator takes a structured purchase (`category`, `valueUsd`) and the Durable Execution Telemetry plugin writes one record per execution to the `/observable-agents/durable-execution-telemetry` log group. A content transform keeps the business fields and the outcome per specialist, and drops the free text and the recommendation.

Two request fields exist for demos:

- `mock: true` skips every model call (planning, the five specialists, synthesis). The workflow, checkpoints, invokes, spans and records are all real. Only the model calls are replaced, which makes a few hundred executions cheap and quick. The record carries `input.mock` so queries can tell them apart.
- `simulate: { specialist, mode: "fail" | "slow" }` makes one specialist fail or run slowly.

One business rule makes failures correlate with a dimension. Risk assessment is mandatory above $10,000. If that specialist is unavailable for a purchase above the limit, the execution fails with `RiskAssessmentRequiredError`. Below the limit the workflow degrades and completes.

Seed a fleet, then an incident:

```bash
npx tsx scripts/seed-fleet.ts --count 200 --concurrency 12
npx tsx scripts/seed-fleet.ts --count 60 --incident     # risk assessment fails after the first 40 percent
```

The `observable-agents-failed-purchase-executions` alarm fires when three or more executions fail within a minute. The investigation from there is in [docs/investigation.md](docs/investigation.md).

## Queries

```bash
./scripts/run-query.sh queries/14-fleet/01-failures-by-category-and-value.logsinsights
./scripts/run-query.sh queries/13-analysis/s1-span-inventory.logsinsights TRACE_IDS='["<traceId>"]'
```

Each query file names its log groups in a `# Log group:` comment. `MINUTES` sets the time window (default 120).

## Tests

```bash
npm run typecheck && npm run lint && npm test
```

The tests run the real durable execution engine locally (`LocalDurableTestRunner`) with the model calls mocked. They cover steps 01 to 08 and 14, including approve and reject at the approval, replay of finished steps, and the step 14 business rules.

## Gotchas

- The wrapper is `/opt/otel-instrument` for the AWS Lambda Layer for OpenTelemetry and `/opt/otel-handler` for the classic ADOT layer (see the `ADOT_LAYER` option in Deploy). Both layers send spans through X-Ray, so functions need `Tracing: Active` and the X-Ray write policy.
- X-Ray's default rule samples about 5 percent of requests. The stack adds a sampling rule, `observable-agents-sample-all` with priority 100, that traces everything so any failed execution in a seeded fleet has a trace. In production, sample and keep the traces of failures. The rule name and priority are account-wide per region, so deploy one copy of the stack per account and region, or run `SAMPLING_RULE=off npm run template` for the second stack.
- `context.logger` formats its data argument into the message text (`plan_created { category: 'used-car' }`), so what you pass as data is not queryable as fields. The SDK's own metadata (`executionArn`, `operationName`, `attempt`) and the plugin's `traceId` and `spanId` are separate fields on every `context.logger` record. The telemetry records are the structured source for business dimensions.
- Lambda wraps a JSON string written with `console.log` in the `message` field. The specialists' trace IDs are therefore inside that string, and the correlation query matches the raw event text.
- Logs Insights can lag a few minutes on log groups that just received their first events. `aws logs get-log-events` shows them immediately.
- The telemetry exporter requires every optional AWS SDK client when it loads. Lambda has them, and the Jest config stubs them.
- Invoking a durable function twice with the same `--durable-execution-name` reuses the existing execution, so parallel runs need distinct names (`run-step.sh` adds a random suffix).
- The report job bundles its own AWS SDK client. The durable callback commands are new, so it doesn't rely on the copy in the Lambda runtime.
- After changing anything in the generator, check that the alias moved: `aws lambda get-alias --function-name observable-agents-14-business-context-coordinator --name live --query FunctionVersion`.
- The OpenTelemetry plugin 2.x and the telemetry exporter need `@aws/durable-execution-sdk-js` 3.x, so don't pin the SDK to 2.x.

## License

MIT
