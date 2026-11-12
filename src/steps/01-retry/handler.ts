/**
 * Step 01: the first durable function.
 *
 * Two steps. The first builds a greeting. The second fails on its first attempt
 * and succeeds on the retry. The plain console.log calls show in CloudWatch which
 * code ran again after the replay: "prepare" runs once, "flaky" runs twice, and
 * the handler body runs once per invocation.
 */

import {
  withDurableExecution,
  createRetryStrategy,
  type DurableContext,
} from '@aws/durable-execution-sdk-js'
import { z } from 'zod'

const retryEventSchema = z.object({
  name: z.string().optional(),
})

export const handler = withDurableExecution(async (
  rawEvent: unknown,
  context: DurableContext
): Promise<Record<string, unknown>> => {
  const event = retryEventSchema.parse(rawEvent)

  console.log(JSON.stringify({ event: 'handler_invoked', requestId: context.lambdaContext.awsRequestId }))

  const greeting = await context.step('prepare', async () => {
    console.log(JSON.stringify({ event: 'prepare_body_executed' }))
    return `Hello, ${event.name ?? 'durable world'}`
  })

  const result = await context.step('flaky', async (stepContext) => {
    console.log(JSON.stringify({ event: 'flaky_body_executed', attempt: stepContext.attempt }))
    if (stepContext.attempt < 2) {
      throw new Error('Simulated transient failure on attempt 1')
    }
    return { greeting, succeededOnAttempt: stepContext.attempt }
  }, {
    retryStrategy: createRetryStrategy({
      maxAttempts: 3,
      initialDelay: { seconds: 1 },
      maxDelay: { seconds: 5 },
      backoffRate: 2.0,
    }),
  })

  return { status: 'completed', ...result }
})
