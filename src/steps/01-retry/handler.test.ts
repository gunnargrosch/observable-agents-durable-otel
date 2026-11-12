import { describe, it, expect, beforeAll, afterAll } from '@jest/globals'
import { LocalDurableTestRunner } from '@aws/durable-execution-sdk-js-testing'
import { handler } from './handler.js'

describe('step 01: retry', () => {
  beforeAll(async () => {
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: true })
  })

  afterAll(async () => {
    await LocalDurableTestRunner.teardownTestEnvironment()
  })

  it('should succeed on the second attempt of the flaky step', async () => {
    const runner = new LocalDurableTestRunner({ handlerFunction: handler })

    const output = await runner.run({ payload: { name: 'tests' } })

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult()).toEqual({
      status: 'completed',
      greeting: 'Hello, tests',
      succeededOnAttempt: 2,
    })
  })
})
