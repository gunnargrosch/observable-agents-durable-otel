import { describe, it, expect, beforeAll, afterAll } from '@jest/globals'
import { LocalDurableTestRunner } from '@aws/durable-execution-sdk-js-testing'
import { handler } from './handler.js'

describe('step 03: replay-safe logging', () => {
  let runner: LocalDurableTestRunner

  beforeAll(async () => {
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: true })
  })

  afterAll(async () => {
    await LocalDurableTestRunner.teardownTestEnvironment()
  })

  async function answerApproval(approved: boolean, notes: string): Promise<Awaited<ReturnType<typeof runner.run>>> {
    runner = new LocalDurableTestRunner({ handlerFunction: handler })
    const execution = runner.run({ payload: { name: 'tests' } })
    const approvalCallback = await runner.getOperation('approval')
    const callbackDetails = await approvalCallback.waitForData()
    // The handler uses defaultSerdes, so the callback result is a JSON string.
    await callbackDetails.sendCallbackSuccess(JSON.stringify({ approved, notes }))
    return execution
  }

  it('should suspend at the approval and finish when it is approved', async () => {
    const output = await answerApproval(true, 'Approved')

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult()).toMatchObject({ status: 'completed', greeting: 'Hello, tests', approved: true })
  })

  it('should finish with a rejection when the approval is denied', async () => {
    const output = await answerApproval(false, 'Rejected')

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult()).toMatchObject({ approved: false })
  })
})
