#!/usr/bin/env node
/**
 * Generates template.yaml.
 *
 * The stack has around 30 functions: every step's functions side by side, so any
 * step can be invoked at any time. Most differ only in a few lines (tracing, layer,
 * environment variables), so the template is generated to keep those differences
 * exact. Edit this file, run `npm run template`, commit both.
 */

import { writeFileSync } from 'node:fs'

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

// Two OpenTelemetry layer families for Node.js. Choose one when you run `npm run template`:
//   ADOT_LAYER=classic  the ADOT Node.js layer. Wrapper /opt/otel-handler. A collector
//                       extension receives the spans.
//   ADOT_LAYER=distro   the AWS Lambda Layer for OpenTelemetry (AWSOpenTelemetryDistroJs), the default.
//                       Wrapper /opt/otel-instrument. Application Signals is switched off, and
//                       attribute values are capped: without the cap, a span with a large value
//                       (the agent's prompt and answer) can exceed the 64 KB datagram that the
//                       layer sends to the X-Ray daemon (EMSGSIZE), and that batch is lost,
//                       including the Workflow span.
const ADOT_LAYER_CHOICE = process.env.ADOT_LAYER ?? 'distro'
const APP_SIGNALS = process.env.APP_SIGNALS === 'on'
const ADOT_LAYERS = {
  classic: {
    arn: '!Sub arn:aws:lambda:${AWS::Region}:901920570463:layer:aws-otel-nodejs-arm64-ver-1-30-2:6',
    wrapper: '/opt/otel-handler',
    env: {},
    policies: [],
  },
  distro: {
    arn: '!Sub arn:aws:lambda:${AWS::Region}:615299751070:layer:AWSOpenTelemetryDistroJs:16',
    wrapper: '/opt/otel-instrument',
    env: {
      ...(APP_SIGNALS ? {} : { OTEL_AWS_APPLICATION_SIGNALS_ENABLED: 'false' }),
      ...(process.env.ATTRIBUTE_LIMIT === 'off' ? {} : { OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT: '2048' }),
    },
    policies: APP_SIGNALS ? ['arn:aws:iam::aws:policy/CloudWatchLambdaApplicationSignalsExecutionRolePolicy'] : [],
  },
}
const ADOT = ADOT_LAYERS[ADOT_LAYER_CHOICE]
if (!ADOT) throw new Error(`Unknown ADOT_LAYER "${ADOT_LAYER_CHOICE}". Use "classic" or "distro".`)
// One X-Ray sampling rule per account and region. Set SAMPLING_RULE=off for a second stack.
const SAMPLING_RULE = process.env.SAMPLING_RULE !== 'off'
const DURABLE_POLICY = 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicDurableExecutionRolePolicy'
const XRAY_POLICY = 'arn:aws:iam::aws:policy/AWSXRayDaemonWriteAccess'

const SPECIALISTS = [
  { key: 'PriceResearch', slug: 'price', prompt: 'price-research', envVar: 'PRICE_RESEARCH_FUNCTION', advanced: false },
  { key: 'Financing', slug: 'financing', prompt: 'financing', envVar: 'FINANCING_FUNCTION', advanced: false },
  { key: 'Delivery', slug: 'delivery', prompt: 'delivery', envVar: 'DELIVERY_FUNCTION', advanced: false },
  { key: 'RiskAssessment', slug: 'risk', prompt: 'risk-assessment', envVar: 'RISK_ASSESSMENT_FUNCTION', advanced: true },
  { key: 'ContractReview', slug: 'contract', prompt: 'contract-review', envVar: 'CONTRACT_REVIEW_FUNCTION', advanced: false },
]

// Model IDs are written into the template text, not passed as stack parameters.
// SAM decides whether to publish a new function version from the template text, so a
// parameter value that only changes at deploy time leaves the alias on the old version
// while $LATEST updates. Change a model here (or with the environment variables) and
// run npm run template.
const MODELS = {
  CoordinatorModelId: process.env.COORDINATOR_MODEL ?? 'anthropic.claude-sonnet-5-5',
  SpecialistModelId: process.env.SPECIALIST_MODEL ?? 'anthropic.claude-haiku-5-5',
  AdvancedSpecialistModelId: process.env.ADVANCED_SPECIALIST_MODEL ?? 'anthropic.claude-sonnet-5-5',
}

const indent = (text, spaces) => text.split('\n').map((line) => (line ? ' '.repeat(spaces) + line : line)).join('\n')

const bedrockPolicy = (modelParameters) => `- Statement:
    # InvokeModelWithResponseStream is included because the Strands SDK uses streaming
    # for token generation. The foundation-model ARN has a region wildcard because a
    # global inference profile can route to any region.
    - Effect: Allow
      Action:
        - bedrock:InvokeModel
        - bedrock:InvokeModelWithResponseStream
      Resource:
${modelParameters.map((name) => `        - arn:aws:bedrock:*::foundation-model/${MODELS[name]}
        - !Sub arn:aws:bedrock:\${AWS::Region}:\${AWS::AccountId}:inference-profile/global.${MODELS[name]}`).join('\n')}`

const invokePolicy = (logicalIds) => `- Statement:
    - Effect: Allow
      Action: lambda:InvokeFunction
      Resource:
${logicalIds.map((id) => `        - !GetAtt ${id}.Arn`).join('\n')}`

const telemetryLogPolicy = `- Statement:
    - Effect: Allow
      Action:
        - logs:CreateLogStream
        - logs:PutLogEvents
      Resource: !GetAtt TelemetryLogGroup.Arn`

const callbackPolicy = (coordinatorSuffix) => `- Statement:
    - Effect: Allow
      Action:
        - lambda:SendDurableExecutionCallbackSuccess
        - lambda:SendDurableExecutionCallbackFailure
        - lambda:SendDurableExecutionCallbackHeartbeat
      Resource: !Sub arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:function:\${AWS::StackName}-${coordinatorSuffix}:*`

/**
 * One AWS::Serverless::Function.
 *
 * durable    adds DurableConfig and an alias (durable functions need a qualified ARN)
 * xray       Tracing: Active
 * otelLayer  ADOT Node.js layer and wrapper script
 * bundleAwsSdk  bundle the AWS SDK instead of using the runtime's copy (the durable
 *             callback commands need a recent client)
 */
function fn({ id, suffix, description, dir, handlerFile, memory, timeout, durable, executionTimeout, xray, otelLayer, bundleAwsSdk = false, env = {}, policies = [] }) {
  const environment = { ...env }
  if (otelLayer) Object.assign(environment, { AWS_LAMBDA_EXEC_WRAPPER: ADOT.wrapper, ...ADOT.env })
  const allPolicies = [...(durable ? [`- ${DURABLE_POLICY}`] : []), ...(xray || otelLayer ? [`- ${XRAY_POLICY}`] : []), ...(otelLayer ? ADOT.policies.map((policy) => `- ${policy}`) : []), ...policies]

  const parts = [
    `  ${id}:`,
    `    Type: AWS::Serverless::Function`,
    `    Properties:`,
    `      FunctionName: !Sub \${AWS::StackName}-${suffix}`,
    `      Description: ${description}${durable ? ' (durable)' : ''}`,
    `      CodeUri: src/steps/${dir}/`,
    `      Handler: ${handlerFile}.handler`,
    `      MemorySize: ${memory}`,
    `      Timeout: ${timeout}`,
  ]
  if (xray || otelLayer) parts.push(`      Tracing: Active`)
  if (otelLayer) parts.push(`      Layers:`, `        - ${ADOT.arn}`)
  if (Object.keys(environment).length > 0) {
    parts.push(`      Environment:`, `        Variables:`)
    for (const [name, value] of Object.entries(environment)) parts.push(`          ${name}: ${value}`)
  }
  if (allPolicies.length > 0) {
    parts.push(`      Policies:`, indent(allPolicies.join('\n'), 8))
  }
  if (durable) {
    parts.push(
      `      DurableConfig:`,
      `        ExecutionTimeout: ${executionTimeout}`,
      `        RetentionPeriodInDays: 7`,
      // SAM publishes a new version for code changes only, unless this is set. A config-only
      // change (a model ID, an environment variable) would leave the alias on the old version.
      `      AutoPublishAlias: live`,
      `      AutoPublishAliasAllProperties: true`,
    )
  }
  parts.push(
    `    Metadata:`,
    `      BuildMethod: esbuild`,
    `      BuildProperties:`,
    `        Minify: false`,
    `        Target: es2022`,
    `        Format: esm`,
    `        OutExtension:`,
    `          - .js=.mjs`,
    `        EntryPoints:`,
    `          - ${handlerFile}.ts`,
    ...(bundleAwsSdk ? [] : [`        External:`, `          - '@aws-sdk/*'`]),
    `        Banner:`,
    `          - js=import { createRequire as __bannerCreateRequire } from 'module'; const require = __bannerCreateRequire(import.meta.url);`,
  )
  return parts.join('\n')
}

const section = (title) => `  # ${'-'.repeat(75)}\n  # ${title}\n  # ${'-'.repeat(75)}`

// ---------------------------------------------------------------------------
// Specialist and coordinator sets
// ---------------------------------------------------------------------------

/** Five specialist functions for one step. */
function specialistSet({ step, dir, handlerFile = 'specialist', xray = false, otelLayer = false, mockCapable = false }) {
  return SPECIALISTS.map((specialist) => fn({
    id: `Fn${step}${specialist.key}`,
    suffix: `${step}-${specialist.slug}`,
    description: `Step ${step} ${specialist.prompt} specialist${otelLayer ? ' (OpenTelemetry layer)' : xray ? ' (X-Ray)' : ''}${mockCapable ? ', mock and fault injection' : ''}`,
    dir,
    handlerFile,
    memory: 1024,
    timeout: 120,
    durable: false,
    xray,
    otelLayer,
    env: {
      PROMPT_NAME: specialist.prompt,
      SPECIALIST_MODEL_ID: `global.${MODELS[specialist.advanced ? 'AdvancedSpecialistModelId' : 'SpecialistModelId']}`,
    },
    policies: [bedrockPolicy([specialist.advanced ? 'AdvancedSpecialistModelId' : 'SpecialistModelId'])],
  }))
}

/** One coordinator function that calls the specialist set with the same step prefix. */
function coordinator({ id, suffix, description, dir, specialistStep, xray = false, otelLayer = false, otelPlugin, extraEnv = {}, extraPolicies = [] }) {
  const env = {
    COORDINATOR_MODEL_ID: `global.${MODELS.CoordinatorModelId}`,
    ...Object.fromEntries(SPECIALISTS.map((s) => [s.envVar, `!Ref Fn${specialistStep}${s.key}`])),
    ...(otelPlugin ? { OTEL_PLUGIN: otelPlugin } : {}),
    ...extraEnv,
  }
  return fn({
    id,
    suffix,
    description,
    dir,
    handlerFile: 'coordinator',
    memory: 1536,
    timeout: 300,
    durable: true,
    executionTimeout: 86400,
    xray,
    otelLayer,
    env,
    policies: [
      bedrockPolicy(['CoordinatorModelId']),
      invokePolicy(SPECIALISTS.map((s) => `Fn${specialistStep}${s.key}`)),
      ...extraPolicies,
    ],
  })
}

// ---------------------------------------------------------------------------
// Template
// ---------------------------------------------------------------------------

const resources = []

resources.push(section('Steps 01 to 06: single durable functions'))
resources.push(fn({
  id: 'Fn01Retry', suffix: '01-retry', description: 'Step 01 retry, checkpoint and replay',
  dir: '01-retry', handlerFile: 'handler', memory: 256, timeout: 60, durable: true, executionTimeout: 900,
}))
resources.push(fn({
  id: 'Fn02Callback', suffix: '02-callback', description: 'Step 02 waitForCallback, suspended until approved',
  dir: '02-callback', handlerFile: 'handler', memory: 256, timeout: 60, durable: true, executionTimeout: 3600,
}))
resources.push(fn({
  id: 'Fn04ModelReplay', suffix: '04-model-replay', description: 'Step 04 model call replayed from checkpoint',
  dir: '04-model-replay', handlerFile: 'handler', memory: 256, timeout: 120, durable: true, executionTimeout: 900,
  env: { SPECIALIST_MODEL_ID: `global.${MODELS.SpecialistModelId}` },
  policies: [bedrockPolicy(['SpecialistModelId'])],
}))
resources.push(fn({
  id: 'Fn05Agent', suffix: '05-agent', description: 'Step 05 Strands agent in one durable step',
  dir: '05-agent', handlerFile: 'handler', memory: 1024, timeout: 120, durable: true, executionTimeout: 900,
  env: { SPECIALIST_MODEL_ID: `global.${MODELS.SpecialistModelId}` },
  policies: [bedrockPolicy(['SpecialistModelId'])],
}))
resources.push(fn({
  id: 'Fn06AgentApproval', suffix: '06-agent-approval', description: 'Step 06 agent, then a callback that waits for approval',
  dir: '06-agent-approval', handlerFile: 'handler', memory: 1024, timeout: 120, durable: true, executionTimeout: 900,
  env: { SPECIALIST_MODEL_ID: `global.${MODELS.SpecialistModelId}` },
  policies: [bedrockPolicy(['SpecialistModelId'])],
}))

resources.push(section('Step 07: coordinator with five isolated specialists, no tracing'))
resources.push(coordinator({
  id: 'Fn07Coordinator', suffix: '07-coordinator', description: 'Step 07 coordinator',
  dir: '07-split', specialistStep: '07',
}))
resources.push(...specialistSet({ step: '07', dir: '07-split' }))

resources.push(section('Step 09: the same functions with X-Ray active tracing'))
resources.push(coordinator({
  id: 'Fn09Coordinator', suffix: '09-xray-coordinator', description: 'Step 09 coordinator with X-Ray',
  dir: '07-split', specialistStep: '09', xray: true,
}))
resources.push(...specialistSet({ step: '09', dir: '07-split', xray: true }))

resources.push(section('Step 10: OpenTelemetry plugin on the coordinator (execution mode), specialists untraced'))
resources.push(coordinator({
  id: 'Fn10Coordinator', suffix: '10-otel-coordinator', description: 'Step 10 coordinator with the OpenTelemetry plugin, execution mode',
  dir: '07-split', specialistStep: '10', otelLayer: true, otelPlugin: 'execution',
}))
resources.push(...specialistSet({ step: '10', dir: '07-split' }))

resources.push(section('Step 11: invocation mode, same specialists as step 10'))
resources.push(coordinator({
  id: 'Fn11Coordinator', suffix: '11-otel-invocation-coordinator', description: 'Step 11 coordinator with the OpenTelemetry plugin, invocation mode',
  dir: '07-split', specialistStep: '10', otelLayer: true, otelPlugin: 'invocation',
}))

resources.push(section('Step 12: every function traced, context propagated across invocations'))
resources.push(coordinator({
  id: 'Fn12Coordinator', suffix: '12-otel-all-coordinator', description: 'Step 12 coordinator, all functions traced',
  dir: '07-split', specialistStep: '12', otelLayer: true, otelPlugin: 'execution',
}))
resources.push(...specialistSet({ step: '12', dir: '07-split', otelLayer: true }))

resources.push(section('Step 03: replay-safe logging'))
resources.push(fn({
  id: 'Fn03ReplaySafeLogging', suffix: '03-replay-safe-logging', description: 'Step 03 console.log against context.logger, with trace IDs in the logs',
  dir: '03-replay-safe-logging', handlerFile: 'handler', memory: 256, timeout: 60, durable: true, executionTimeout: 900,
  otelLayer: true, env: { OTEL_PLUGIN: 'execution' },
}))

resources.push(section('Steps 14 and 15: business context, fleet queries, alarm'))
resources.push(`  TelemetryLogGroup:
    Type: AWS::Logs::LogGroup
    Properties:
      LogGroupName: !Sub /\${AWS::StackName}/durable-execution-telemetry
      RetentionInDays: 14`)
resources.push(coordinator({
  id: 'Fn14Coordinator', suffix: '14-business-context-coordinator', description: 'Step 14 coordinator with business context, mock mode and telemetry records',
  dir: '14-business-context', specialistStep: '14', otelLayer: true, otelPlugin: 'execution',
  extraEnv: { TELEMETRY_LOG_GROUP: '!Ref TelemetryLogGroup' },
  extraPolicies: [telemetryLogPolicy],
}))
resources.push(...specialistSet({ step: '14', dir: '14-business-context', otelLayer: true, mockCapable: true }))
resources.push(section('Step 08: long-running job, a vehicle history report the coordinator waits for'))
resources.push(coordinator({
  id: 'Fn08Coordinator', suffix: '08-job-coordinator', description: 'Step 08 coordinator that starts a long-running job and waits for its callback',
  dir: '08-long-running-job', specialistStep: '14', otelLayer: true, otelPlugin: 'execution',
  extraEnv: { TELEMETRY_LOG_GROUP: '!Ref TelemetryLogGroup', REPORT_JOB_FUNCTION: '!Ref Fn08ReportJob' },
  extraPolicies: [telemetryLogPolicy, invokePolicy(['Fn08ReportJob'])],
}))
resources.push(fn({
  id: 'Fn08ReportJob', suffix: '08-report-job', description: 'Step 08 report job. Heartbeats on the coordinator callback, then completes or fails it',
  dir: '08-long-running-job', handlerFile: 'report-job', memory: 512, timeout: 900, durable: false,
  otelLayer: true, bundleAwsSdk: true,
  policies: [callbackPolicy('08-job-coordinator')],
}))
if (SAMPLING_RULE) resources.push(`  SampleEverythingRule:
    # The default X-Ray rule samples about 5 percent of requests. For the demo every
    # execution gets a trace, so any failed execution in the fleet can be followed to
    # its trace. In production, sample and keep the traces of failures.
    Type: AWS::XRay::SamplingRule
    Properties:
      SamplingRule:
        RuleName: observable-agents-sample-all
        Priority: 100
        FixedRate: 1.0
        ReservoirSize: 0
        ServiceName: observable-agents-*
        ServiceType: '*'
        Host: '*'
        HTTPMethod: '*'
        URLPath: '*'
        ResourceARN: '*'
        Version: 1`)
resources.push(`  FailedExecutionsMetricFilter:
    Type: AWS::Logs::MetricFilter
    Properties:
      LogGroupName: !Ref TelemetryLogGroup
      FilterPattern: '{ $.recordType = "DurableExecutionTelemetry" && $.status = "FAILED" }'
      MetricTransformations:
        - MetricNamespace: ObservableAgents
          MetricName: FailedExecutions
          MetricValue: '1'
          Unit: Count

  FailedExecutionsAlarm:
    Type: AWS::CloudWatch::Alarm
    Properties:
      AlarmName: !Sub \${AWS::StackName}-failed-purchase-executions
      AlarmDescription: Three or more purchasing executions failed within a minute. Start with the failures by purchase category and value band in Logs Insights.
      Namespace: ObservableAgents
      MetricName: FailedExecutions
      Statistic: Sum
      Period: 60
      EvaluationPeriods: 1
      Threshold: 3
      ComparisonOperator: GreaterThanOrEqualToThreshold
      TreatMissingData: notBreaching`)

const template = `# Generated by scripts/generate-template.mjs. Edit the generator, then run: npm run template
AWSTemplateFormatVersion: '2010-09-09'
Transform: AWS::Serverless-2016-10-31
Description: |
  Observable agents with AWS Lambda Durable Functions and OpenTelemetry.
  Demo stack for re:Invent 2026 COM326: every step's functions side by side,
  from a two-step retry demo to a purchasing coordinator with five specialists,
  traces, business-context telemetry and an alarm.

Globals:
  Function:
    Runtime: nodejs24.x
    Architectures:
      - arm64
    LoggingConfig:
      LogFormat: JSON

Resources:
${resources.join('\n\n')}

Outputs:
  TelemetryLogGroupName:
    Description: Log group with one Durable Execution Telemetry record per step 14 execution
    Value: !Ref TelemetryLogGroup
`

writeFileSync(new URL('../template.yaml', import.meta.url), template)
console.log(`template.yaml written, ${template.split('\n').length} lines`)
