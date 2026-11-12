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

describe('step 06: agent with approval', () => {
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

  async function answerApproval(approved: boolean, notes: string): Promise<Awaited<ReturnType<typeof runner.run>>> {
    const execution = runner.run({ payload })
    const approvalCallback = await runner.getOperation('approval')
    const callbackDetails = await approvalCallback.waitForData()
    await callbackDetails.sendCallbackSuccess(JSON.stringify({ approved, notes }))
    return execution
  }

  it('should suspend after the agent and return approved when a person approves', async () => {
    const output = await answerApproval(true, 'Approved')

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult()).toEqual({ status: 'approved', answer: 'About $348 a month.', approverNotes: 'Approved' })
    // The replay after the approval does not call the model again.
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('should return rejected, keeping the answer, when a person rejects', async () => {
    const output = await answerApproval(false, 'Rejected')

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult()).toEqual({ status: 'rejected', answer: 'About $348 a month.', approverNotes: 'Rejected' })
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
