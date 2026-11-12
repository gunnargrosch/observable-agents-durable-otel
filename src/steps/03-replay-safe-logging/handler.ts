/**
 * Step 03: replay-safe logging.
 *
 * The same handler as step 02 (retry, then a callback that waits for approval),
 * with the OpenTelemetry plugin on and every line logged twice: once with
 * console.log and once with context.logger.
 *
 * Code outside a step runs again on every replay. console.log prints each of
 * those lines once per invocation, so a workflow that replays five times has five
 * copies of every top-level line. context.logger is replay-aware: it stays silent
 * while the SDK replays and only logs what is new. With the plugin on, its records
 * also carry the active traceId and spanId, so a log line can be matched to the
 * trace.
 */

import {
  withDurableExecution,
  createRetryStrategy,
  defaultSerdes,
  type DurableContext,
} from '@aws/durable-execution-sdk-js'
import { z } from 'zod'
import { loadOtelPlugins } from '../../lib/otel.js'

const loggingEventSchema = z.object({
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
  const event = loggingEventSchema.parse(rawEvent)

  // Top-level code: runs again on every replay.
  console.log(JSON.stringify({ event: 'top_level_console_log' }))
  context.logger.info('top_level_context_logger')

  const greeting = await context.step('prepare', async () => {
    console.log(JSON.stringify({ event: 'prepare_console_log' }))
    context.logger.info('prepare_context_logger')
    return `Hello, ${event.name ?? 'durable world'}`
  })

  const flaky = await context.step('flaky', async (stepContext) => {
    context.logger.info('flaky_context_logger', { attempt: stepContext.attempt })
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

  const approval = approvalPayloadSchema.parse(await context.waitForCallback<unknown>(
    'approval',
    async (callbackId) => {
      context.logger.info('approval_callback_created', { callbackId })
    },
    { timeout: { minutes: 30 }, serdes: defaultSerdes }
  ))

  // After the callback there is one more invocation, and one more replay of the lines above.
  console.log(JSON.stringify({ event: 'after_approval_console_log' }))
  context.logger.info('after_approval_context_logger', { approved: approval.approved })

  return { status: 'completed', greeting, ...flaky, approved: approval.approved }
}, { plugins: loadOtelPlugins() })
