/**
 * Step 06: the agent, then a person approves.
 *
 * Step 05 plus the approval callback from step 02. The agent's answer is
 * checkpointed, then the function suspends in waitForCallback until someone
 * approves or rejects it with scripts/approve.sh. A replay after the approval
 * does not call the model again. This is the shape of the finished workflow in
 * miniature: an agent, a human decision, a result. Step 07 replaces the one
 * agent with a planner and five specialists.
 */

import {
  withDurableExecution,
  createRetryStrategy,
  JitterStrategy,
  defaultSerdes,
  type DurableContext,
} from '@aws/durable-execution-sdk-js'
import { Agent, tool } from '@strands-agents/sdk'
import { z } from 'zod'
import { loadOtelPlugins } from '../../lib/otel.js'
import { createModel, SPECIALIST_MODEL } from '../../lib/models.js'

const agentEventSchema = z.object({
  request: z.string().min(1),
})

const approvalPayloadSchema = z.object({
  approved: z.boolean(),
  notes: z.string().optional(),
})

const model = createModel(SPECIALIST_MODEL)

const monthlyPayment = tool({
  name: 'monthly_payment',
  description: 'Calculate the monthly payment of a loan with a fixed annual interest rate.',
  inputSchema: z.object({
    principal: z.number().describe('Loan amount'),
    annualRatePercent: z.number().describe('Annual interest rate in percent'),
    months: z.number().describe('Loan term in months'),
  }),
  callback: async ({ principal, annualRatePercent, months }) => {
    const monthlyRate = annualRatePercent / 100 / 12
    const payment = monthlyRate === 0
      ? principal / months
      : (principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -months))
    return `Monthly payment: ${payment.toFixed(2)}`
  },
})

const bedrockRetry = createRetryStrategy({
  maxAttempts: 3,
  initialDelay: { seconds: 2 },
  maxDelay: { seconds: 30 },
  backoffRate: 2.0,
  jitter: JitterStrategy.FULL,
})

export const handler = withDurableExecution(async (
  rawEvent: unknown,
  context: DurableContext
): Promise<Record<string, unknown>> => {
  const event = agentEventSchema.parse(rawEvent)

  const answer = await context.step('agent', async () => {
    const agent = new Agent({
      model,
      systemPrompt: 'You are a concise purchasing assistant. Use the monthly_payment tool for any loan calculation.',
      tools: [monthlyPayment],
      printer: false,
    })
    const result = await agent.invoke(event.request)
    return result.toString()
  }, { retryStrategy: bedrockRetry })

  context.logger.info('awaiting_approval')

  // Nothing runs and nothing is billed while the function waits for the person.
  const approval = approvalPayloadSchema.parse(await context.waitForCallback<unknown>(
    'approval',
    async (callbackId) => {
      context.logger.info('approval_callback_created', { callbackId })
    },
    { timeout: { minutes: 30 }, serdes: defaultSerdes }
  ))

  if (!approval.approved) {
    return { status: 'rejected', answer, approverNotes: approval.notes }
  }

  return { status: 'approved', answer, approverNotes: approval.notes }
}, { plugins: loadOtelPlugins() })
