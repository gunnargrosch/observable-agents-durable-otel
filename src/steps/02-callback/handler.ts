/**
 * Step 02: waiting for a callback.
 *
 * Step 01 plus context.waitForCallback(). The function creates a callback, hands
 * its ID to whoever should answer, and suspends. Nothing runs and nothing is billed
 * until something outside completes the callback: a person approving a purchase,
 * a long-running job reporting back, another system. The same operation runs the
 * approval in the coordinator and the vehicle history job later on.
 *
 * Complete it with scripts/approve.sh. Compare the wall clock of the execution
 * with the billed durations of the handler invocations.
 */

import {
  withDurableExecution,
  createRetryStrategy,
  defaultSerdes,
  type DurableContext,
} from '@aws/durable-execution-sdk-js'
import { z } from 'zod'

const approvalEventSchema = z.object({
  name: z.string().optional(),
})

const approvalPayloadSchema = z.object({
  approved: z.boolean(),
  notes: z.string().optional(),
})

export const handler = withDurableExecution(async (
  rawEvent: unknown,
  context: DurableContext
): Promise<Record<string, unknown>> => {
  const event = approvalEventSchema.parse(rawEvent)

  console.log(JSON.stringify({ event: 'handler_invoked', requestId: context.lambdaContext.awsRequestId }))

  const greeting = await context.step('prepare', async () => {
    console.log(JSON.stringify({ event: 'prepare_body_executed' }))
    return `Hello, ${event.name ?? 'durable world'}`
  })

  const flaky = await context.step('flaky', async (stepContext) => {
    console.log(JSON.stringify({ event: 'flaky_body_executed', attempt: stepContext.attempt }))
    if (stepContext.attempt < 2) {
      throw new Error('Simulated transient failure on attempt 1')
    }
    return { succeededOnAttempt: stepContext.attempt }
  }, {
    retryStrategy: createRetryStrategy({
      maxAttempts: 3,
      initialDelay: { seconds: 1 },
      maxDelay: { seconds: 5 },
      backoffRate: 2.0,
    }),
  })

  // The function is not running while it waits. The submitter runs once, when the
  // callback is created, and is not repeated on replay.
  const approval = approvalPayloadSchema.parse(await context.waitForCallback<unknown>(
    'approval',
    async (callbackId) => {
      console.log(JSON.stringify({ event: 'approval_callback_created', callbackId }))
    },
    { timeout: { minutes: 30 }, serdes: defaultSerdes }
  ))

  const finished = await context.step('finish', async () => {
    console.log(JSON.stringify({ event: 'finish_body_executed', approved: approval.approved }))
    return approval.approved ? 'approved' : 'rejected'
  })

  return { status: 'completed', greeting, flaky, approval, finished }
})
