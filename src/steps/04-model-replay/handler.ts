/**
 * Step 04: invoke a model, fail, retry.
 *
 * Two durable steps that each call Claude on Bedrock. Step B asks the model to
 * shorten step A's answer, then fails on its first attempt (failStepBAttempts).
 * On the retry the handler replays from the top: step A returns its checkpointed
 * text without calling Bedrock again, only step B calls the model again.
 * Every real model call is logged with its Bedrock request ID, through
 * context.logger, so the replay is visible in CloudWatch without duplicate lines.
 * The OpenTelemetry plugin from step 03 is on: the trace shows both attempts of
 * step B and the model call inside each.
 */

import {
  withDurableExecution,
  type DurableContext,
} from '@aws/durable-execution-sdk-js'
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime'
import { z } from 'zod'
import { loadOtelPlugins } from '../../lib/otel.js'

const MODEL_ID = process.env.SPECIALIST_MODEL_ID ?? 'global.anthropic.claude-haiku-5-5'
const bedrock = new BedrockRuntimeClient({})

const modelReplayEventSchema = z.object({
  prompt: z.string().min(1).default('In one sentence, explain what a checkpoint is in a durable workflow.'),
  failStepBAttempts: z.number().int().min(0).max(3).default(1),
})

class SimulatedStepFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SimulatedStepFailure'
  }
}

async function converse(prompt: string): Promise<{ text: string; bedrockRequestId: string }> {
  const response = await bedrock.send(new ConverseCommand({
    modelId: MODEL_ID,
    messages: [{ role: 'user', content: [{ text: prompt }] }],
    inferenceConfig: { maxTokens: 200 },
  }))
  const text = response.output?.message?.content?.[0]?.text
  if (!text) throw new Error('Bedrock returned no text')
  return { text, bedrockRequestId: response.$metadata.requestId ?? 'unknown' }
}

export const handler = withDurableExecution(async (
  rawEvent: unknown,
  context: DurableContext
): Promise<Record<string, unknown>> => {
  const event = modelReplayEventSchema.parse(rawEvent)

  context.logger.info('handler_started')

  const stepA = await context.step('model-a', async () => {
    const { text, bedrockRequestId } = await converse(event.prompt)
    context.logger.info('step_a_bedrock_call', { bedrockRequestId })
    return text
  })

  const stepB = await context.step('model-b', async (stepContext) => {
    const { text, bedrockRequestId } = await converse(`Shorten this to five words: ${stepA}`)
    context.logger.info('step_b_bedrock_call', { attempt: stepContext.attempt, bedrockRequestId })
    // Raised after the model returned, so the retry visibly repeats the model call.
    if (stepContext.attempt <= event.failStepBAttempts) {
      throw new SimulatedStepFailure(`Simulated failure of step B on attempt ${stepContext.attempt}`)
    }
    return text
  }, {
    retryStrategy: (error, attemptCount) =>
      error.name === 'SimulatedStepFailure' && attemptCount <= event.failStepBAttempts
        ? { shouldRetry: true, delay: { seconds: 2 } }
        : { shouldRetry: false },
  })

  return { status: 'completed', modelId: MODEL_ID, stepA, stepB, failStepBAttempts: event.failStepBAttempts }
}, { plugins: loadOtelPlugins() })
