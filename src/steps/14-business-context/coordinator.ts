/**
 * Step 14 coordinator: the step 07 coordinator with business context.
 *
 * Differences from step 07:
 *
 *   - The input carries a structured purchase (category and value), so every
 *     execution can be grouped by what was bought and for how much.
 *   - The Durable Execution Telemetry plugin writes one record per execution to a
 *     CloudWatch log group. A content transform keeps the business fields and drops
 *     the free text, so Logs Insights can query across the whole fleet.
 *   - The OpenTelemetry plugin is on (OTEL_PLUGIN), so context.logger records carry
 *     the trace ID.
 *   - mock: true skips the planning, specialist and synthesis model calls. The
 *     workflow, the checkpoints, the invokes and the telemetry are all real.
 *   - simulate makes one specialist fail or run slowly.
 *   - Risk assessment is mandatory above RISK_REQUIRED_ABOVE_USD. If that specialist
 *     is unavailable for a purchase above the limit the execution fails. For a
 *     smaller purchase the workflow degrades and still completes.
 */

import {
  withDurableExecution,
  createRetryStrategy,
  JitterStrategy,
  defaultSerdes,
  type DurableContext,
} from '@aws/durable-execution-sdk-js'
import {
  durableExecutionTelemetry,
  CloudWatchLogsExporter,
} from '@aws/durable-execution-sdk-js-telemetry-exporter'
import { Agent, tool } from '@strands-agents/sdk'
import { z } from 'zod'
import { createModel, COORDINATOR_MODEL } from '../../lib/models.js'
import { loadPrompt } from '../../lib/prompts.js'
import { loadOtelPlugins } from '../../lib/otel.js'
import {
  RISK_REQUIRED_ABOVE_USD,
  SPECIALIST_DISPLAY,
  SPECIALIST_NAMES,
  type SpecialistName,
  describePurchase,
  purchaseSchema,
  selectSpecialists,
  simulateSchema,
  specialistKey,
  valueBand,
} from '../../lib/business.js'

// ---------------------------------------------------------------------------
// Types and schemas
// ---------------------------------------------------------------------------

const coordinatorEventSchema = z.object({
  request: z.string().min(1).optional(),
  purchase: purchaseSchema,
  requireApproval: z.boolean().default(false),
  mock: z.boolean().default(false),
  simulate: simulateSchema.optional(),
})

interface ApprovalPayload {
  approved: boolean
  notes?: string
}

interface AnalysisPlan {
  specialists: { name: SpecialistName; prompt: string }[]
}

type SpecialistStatus = 'ok' | 'failed' | 'skipped'

/** What the telemetry record keeps of the execution output. */
const outputSummarySchema = z.object({
  status: z.string(),
  specialists: z.record(z.string(), z.string()),
  purchase: z.object({ category: z.string(), valueBand: z.string() }),
  mock: z.boolean(),
})

class RiskAssessmentRequiredError extends Error {
  constructor(valueUsd: number) {
    super(`Risk assessment is required above $${RISK_REQUIRED_ABOVE_USD} and was unavailable for a $${valueUsd} purchase`)
    this.name = 'RiskAssessmentRequiredError'
  }
}

// ---------------------------------------------------------------------------
// Module-scope configuration (initialized once per cold start)
// ---------------------------------------------------------------------------

const planPrompt = loadPrompt('coordinator-plan')
const synthesisPrompt = loadPrompt('coordinator-synthesis')
const model = createModel(COORDINATOR_MODEL)

const bedrockRetry = createRetryStrategy({
  maxAttempts: 3,
  initialDelay: { seconds: 2 },
  maxDelay: { seconds: 30 },
  backoffRate: 2.0,
  jitter: JitterStrategy.FULL,
})

const SPECIALIST_FUNCTIONS: Record<SpecialistName, string | undefined> = {
  'price-research': process.env.PRICE_RESEARCH_FUNCTION,
  financing: process.env.FINANCING_FUNCTION,
  delivery: process.env.DELIVERY_FUNCTION,
  'risk-assessment': process.env.RISK_ASSESSMENT_FUNCTION,
  'contract-review': process.env.CONTRACT_REVIEW_FUNCTION,
}

const telemetryLogGroup = process.env.TELEMETRY_LOG_GROUP

// The Durable Execution Telemetry plugin. With TELEMETRY_LOG_GROUP set, records go
// to that log group. Without it they go to the function's own log group.
const telemetry = durableExecutionTelemetry({
  exporters: telemetryLogGroup
    ? [new CloudWatchLogsExporter({ logGroupName: telemetryLogGroup })]
    : undefined,
  content: {
    // Keep the business dimensions, drop the free text.
    input: (input) => {
      const parsed = coordinatorEventSchema.safeParse(input)
      if (!parsed.success) return { invalidInput: true }
      const { purchase, mock, requireApproval, simulate } = parsed.data
      return {
        category: purchase.category,
        valueUsd: purchase.valueUsd,
        valueBand: valueBand(purchase.valueUsd),
        requireApproval,
        mock,
        simulatedSpecialist: simulate?.specialist ?? null,
        simulatedMode: simulate?.mode ?? null,
      }
    },
    // Keep the outcome per specialist, drop the recommendation text.
    output: (output) => {
      const parsed = outputSummarySchema.safeParse(output)
      return parsed.success ? parsed.data : { unrecognizedOutput: true }
    },
  },
})

const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export const handler = withDurableExecution(async (
  rawEvent: unknown,
  context: DurableContext
): Promise<Record<string, unknown>> => {
  const event = coordinatorEventSchema.parse(rawEvent)
  const request = event.request ?? describePurchase(event.purchase)
  const band = valueBand(event.purchase.valueUsd)

  context.logger.info('purchase_received', {
    category: event.purchase.category,
    valueBand: band,
    mock: event.mock,
    requireApproval: event.requireApproval,
  })

  // Plan: which specialists to consult. Mock runs use the rule-based selection.
  const plan = await context.step<AnalysisPlan>('plan', async () => {
    if (event.mock) {
      await sleep(400)
      return { specialists: selectSpecialists(event.purchase).map((name) => ({ name, prompt: request })) }
    }

    let capturedPlan: AnalysisPlan | null = null
    const planTool = tool({
      name: 'create_analysis_plan',
      description: 'Create an analysis plan specifying which specialists to consult and what to ask each one.',
      inputSchema: z.object({
        specialists: z.array(z.object({
          name: z.enum(SPECIALIST_NAMES),
          prompt: z.string().describe('The specific analysis request for this specialist, including relevant purchase details'),
        })),
      }),
      callback: async (input) => {
        capturedPlan = input
        return `Plan created: consulting ${input.specialists.map((s) => s.name).join(', ')}.`
      },
    })

    const agent = new Agent({ model, systemPrompt: planPrompt, tools: [planTool], printer: false })
    await agent.invoke(request)

    if (!capturedPlan) throw new Error('Planning agent did not call create_analysis_plan')
    return capturedPlan
  }, { retryStrategy: bedrockRetry })

  const calledNames = plan.specialists.map((s) => SPECIALIST_DISPLAY[s.name])
  const skippedNames = SPECIALIST_NAMES
    .filter((name) => !plan.specialists.some((s) => s.name === name))
    .map((name) => SPECIALIST_DISPLAY[name])

  context.logger.info('plan_created', {
    category: event.purchase.category,
    valueBand: band,
    specialistsCalled: calledNames,
    specialistsSkipped: skippedNames,
  })

  // Consult the specialists in parallel. A failing specialist degrades the
  // result instead of failing the whole parallel block.
  const results = await context.parallel<{ name: SpecialistName; ok: boolean; response: string }>('specialists',
    plan.specialists.map((spec) => ({
      name: spec.name,
      func: async (childContext) => {
        const functionName = SPECIALIST_FUNCTIONS[spec.name]
        try {
          if (!functionName) throw new Error(`No function configured for ${spec.name}`)
          const simulateForThisSpecialist = event.simulate?.specialist === spec.name
            ? { mode: event.simulate.mode, slowMs: event.simulate.slowMs }
            : undefined
          const result = await childContext.invoke<
            { prompt: string; mock: boolean; simulate?: { mode: 'fail' | 'slow'; slowMs: number } },
            { response: string }
          >(spec.name, functionName, { prompt: spec.prompt, mock: event.mock, simulate: simulateForThisSpecialist })
          return { name: spec.name, ok: true, response: result.response }
        } catch (err) {
          const message = err instanceof Error ? err.message : 'unknown error'
          childContext.logger.warn('specialist_failed', {
            specialist: spec.name,
            category: event.purchase.category,
            valueBand: band,
            error: message,
          })
          return { name: spec.name, ok: false, response: `[${SPECIALIST_DISPLAY[spec.name]} unavailable: ${message}]` }
        }
      },
    }))
  )

  const outcomes = results.succeeded().map((item) => item.result)

  const specialistStatus: Record<string, SpecialistStatus> = {}
  for (const name of SPECIALIST_NAMES) {
    const outcome = outcomes.find((o) => o.name === name)
    specialistStatus[specialistKey(name)] = outcome ? (outcome.ok ? 'ok' : 'failed') : 'skipped'
  }

  context.logger.info('specialists_completed', {
    category: event.purchase.category,
    valueBand: band,
    count: plan.specialists.length,
    failed: outcomes.filter((o) => !o.ok).map((o) => o.name),
  })

  // Business rule: no recommendation above the limit without a risk assessment.
  const riskOutcome = outcomes.find((o) => o.name === 'risk-assessment')
  if (riskOutcome && !riskOutcome.ok && event.purchase.valueUsd > RISK_REQUIRED_ABOVE_USD) {
    context.logger.error('risk_assessment_required', { category: event.purchase.category, valueBand: band })
    throw new RiskAssessmentRequiredError(event.purchase.valueUsd)
  }

  const recommendation = await context.step('synthesize', async () => {
    if (event.mock) {
      await sleep(600)
      const degraded = outcomes.filter((o) => !o.ok).map((o) => SPECIALIST_DISPLAY[o.name])
      return `[mock] Recommendation for a ${event.purchase.category} at $${event.purchase.valueUsd}.`
        + (degraded.length > 0 ? ` Based on partial input: ${degraded.join(', ')} unavailable.` : '')
    }

    const findings = outcomes
      .map((o) => `## ${SPECIALIST_DISPLAY[o.name]}\n${o.response}`)
      .join('\n\n')
    const agent = new Agent({ model, systemPrompt: synthesisPrompt, printer: false })
    const result = await agent.invoke(`Purchase request: ${request}\n\nSpecialist findings:\n\n${findings}`)
    const text = result.toString()
    if (!text || text === '[object Object]') throw new Error('Synthesis agent returned empty response')
    return text
  }, { retryStrategy: bedrockRetry })

  const routing = { called: calledNames, skipped: skippedNames }

  if (event.requireApproval) {
    context.logger.info('awaiting_approval', { category: event.purchase.category, valueBand: band })

    const approval = await context.waitForCallback<ApprovalPayload>(
      'approval',
      async (callbackId) => {
        context.logger.info('approval_callback_created', { callbackId })
      },
      { timeout: { hours: 24 }, serdes: defaultSerdes }
    )

    context.logger.info('approval_received', { approved: approval.approved })

    if (!approval.approved) {
      return {
        status: 'rejected',
        recommendation,
        routing,
        specialists: specialistStatus,
        purchase: { category: event.purchase.category, valueBand: band },
        mock: event.mock,
        approverNotes: approval.notes,
      }
    }
  }

  context.logger.info('request_completed', { category: event.purchase.category, valueBand: band })

  return {
    status: event.requireApproval ? 'approved' : 'completed',
    recommendation,
    routing,
    specialists: specialistStatus,
    purchase: { category: event.purchase.category, valueBand: band },
    mock: event.mock,
  }
}, { plugins: [...loadOtelPlugins(), telemetry] })
