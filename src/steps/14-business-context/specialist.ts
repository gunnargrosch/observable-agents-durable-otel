/**
 * Step 14 specialist: the shared specialist handler with two demo switches.
 *
 *   mock      skip the Bedrock call and return a canned answer after a realistic delay
 *   simulate  make this specialist fail or run slowly (fault injection for the fleet)
 *
 * Logs carry the trace ID so they can be matched to the trace.
 */

import type { Context } from 'aws-lambda'
import { Agent } from '@strands-agents/sdk'
import { z } from 'zod'
import { createModel, SPECIALIST_MODEL } from '../../lib/models.js'
import { loadPrompt } from '../../lib/prompts.js'
import { loadSpecialistTools } from '../../lib/specialist-tools.js'
import { makeTracedLogger } from '../../lib/traced-logger.js'
import { SPECIALIST_NAMES } from '../../lib/business.js'

const promptName = process.env.PROMPT_NAME!
if (!promptName) throw new Error('PROMPT_NAME environment variable is required')

const systemPrompt = loadPrompt(promptName)
const model = createModel(SPECIALIST_MODEL)

const specialistEventSchema = z.object({
  prompt: z.string().min(1, 'prompt must not be empty'),
  mock: z.boolean().default(false),
  simulate: z.object({
    mode: z.enum(['fail', 'slow']),
    slowMs: z.number().int().positive().max(45_000).default(15_000),
  }).optional(),
})

/** Typical model latency per specialist, in milliseconds, used for mock runs. */
const MOCK_BASE_LATENCY_MS: Record<(typeof SPECIALIST_NAMES)[number], number> = {
  'price-research': 700,
  financing: 900,
  delivery: 600,
  'risk-assessment': 2_400,
  'contract-review': 1_100,
}

const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

export const handler = async (
  rawEvent: unknown,
  context: Context
): Promise<{ response: string }> => {
  const event = specialistEventSchema.parse(rawEvent)
  const logger = makeTracedLogger({ handler: promptName, requestId: context.awsRequestId })
  const startMs = Date.now()

  try {
    logger.info('request_received', { promptLength: event.prompt.length, mock: event.mock, simulate: event.simulate?.mode })

    if (event.simulate?.mode === 'fail') {
      throw new Error(`Simulated failure in ${promptName}`)
    }
    if (event.simulate?.mode === 'slow') {
      await sleep(event.simulate.slowMs)
    }

    let response: string
    if (event.mock) {
      const baseLatencyMs = MOCK_BASE_LATENCY_MS[promptName as keyof typeof MOCK_BASE_LATENCY_MS] ?? 800
      await sleep(baseLatencyMs + Math.floor(Math.random() * 400))
      response = `[mock] ${promptName} analysis for: ${event.prompt.slice(0, 120)}`
    } else {
      const tools = loadSpecialistTools(promptName, logger)
      const agent = new Agent({ model, systemPrompt, tools, printer: false })
      const result = await agent.invoke(event.prompt)
      response = result.toString()
    }

    logger.info('request_completed', { durationMs: Date.now() - startMs, responseLength: response.length })
    return { response }
  } catch (err) {
    logger.error('request_failed', {
      durationMs: Date.now() - startMs,
      error: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}
