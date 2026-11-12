import { jest, describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals'
import { LocalDurableTestRunner } from '@aws/durable-execution-sdk-js-testing'

const invoke = jest.fn<() => Promise<{ toString: () => string }>>()

// @strands-agents/sdk is ESM-only, so the test provides the exports the handler uses.
jest.mock('@strands-agents/sdk', () => ({
  Agent: jest.fn().mockImplementation(() => ({ invoke })),
  BedrockModel: jest.fn().mockImplementation(() => ({})),
  tool: jest.fn().mockImplementation((...args: unknown[]) => args[0] as Record<string, unknown>),
}))

import { handler } from './handler.js'

const payload = { request: 'What is the monthly payment on $18,000 at 6 percent for 60 months?' }

describe('step 05: agent', () => {
  let runner: LocalDurableTestRunner

  beforeAll(async () => {
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: true })
  })

  afterAll(async () => {
    await LocalDurableTestRunner.teardownTestEnvironment()
  })

  beforeEach(() => {
    invoke.mockReset()
    invoke.mockResolvedValue({ toString: () => 'About $348 a month.' })
    runner = new LocalDurableTestRunner({ handlerFunction: handler })
  })

  it('should run the agent once inside one durable step', async () => {
    const output = await runner.run({ payload })

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult()).toMatchObject({ answer: 'About $348 a month.' })
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('should reject a request without text', async () => {
    const output = await runner.run({ payload: { request: '' } })

    expect(output.getStatus()).toBe('FAILED')
  })
})
