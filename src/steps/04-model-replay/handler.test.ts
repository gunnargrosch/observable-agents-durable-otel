import { jest, describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals'
import { LocalDurableTestRunner } from '@aws/durable-execution-sdk-js-testing'

const send = jest.fn<(command: unknown) => Promise<unknown>>()

jest.mock('@aws-sdk/client-bedrock-runtime', () => ({
  BedrockRuntimeClient: jest.fn().mockImplementation(() => ({ send })),
  ConverseCommand: jest.fn().mockImplementation((input: unknown) => input),
}))

import { handler } from './handler.js'

describe('step 04: model replay', () => {
  beforeAll(async () => {
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: true })
  })

  afterAll(async () => {
    await LocalDurableTestRunner.teardownTestEnvironment()
  })

  beforeEach(() => {
    send.mockReset()
    send.mockResolvedValue({
      output: { message: { content: [{ text: 'A model answer' }] } },
      $metadata: { requestId: 'request-id' },
    })
  })

  it('should not call the model again for the step that already finished', async () => {
    const runner = new LocalDurableTestRunner({ handlerFunction: handler })

    const output = await runner.run({ payload: { failStepBAttempts: 1 } })

    expect(output.getStatus()).toBe('SUCCEEDED')
    // Step A once, step B twice (the first attempt fails after the model returned).
    expect(send).toHaveBeenCalledTimes(3)
    expect(output.getResult()).toMatchObject({ status: 'completed', stepA: 'A model answer', failStepBAttempts: 1 })
  })

  it('should call each step once when nothing fails', async () => {
    const runner = new LocalDurableTestRunner({ handlerFunction: handler })

    const output = await runner.run({ payload: { failStepBAttempts: 0 } })

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(send).toHaveBeenCalledTimes(2)
  })
})
