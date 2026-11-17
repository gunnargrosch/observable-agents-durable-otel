/**
 * Step 05: the first agent.
 *
 * A Strands agent with one tool (monthly loan payment) runs inside a single
 * durable step. The whole agent loop, model calls and tool calls, is one
 * checkpointed unit: if the step fails the retry re-runs the loop, if it
 * succeeds a replay never calls the model again. The history shows one step.
 */

import {
  withDurableExecution,
  createRetryStrategy,
  JitterStrategy,
  type DurableContext,
} from '@aws/durable-execution-sdk-js'
import { Agent, tool } from '@strands-agents/sdk'
import { z } from 'zod'
import { createModel, SPECIALIST_MODEL } from '../../lib/models.js'
import { loadOtelPlugins } from '../../lib/otel.js'

const agentEventSchema = z.object({
  request: z.string().min(1),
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

  return { status: 'completed', answer }
}, { plugins: loadOtelPlugins() })
