import { jest, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals'

/**
 * Durable execution tests for the step 08 coordinator: the long-running job.
 * The report job is mocked. The test plays the job's part by completing, failing
 * or timing out the callback.
 */

import { LocalDurableTestRunner } from '@aws/durable-execution-sdk-js-testing'

process.env.COORDINATOR_MODEL_ID = 'test-model'
process.env.PRICE_RESEARCH_FUNCTION = 'PriceResearchFunction'
process.env.FINANCING_FUNCTION = 'FinancingFunction'
process.env.DELIVERY_FUNCTION = 'DeliveryFunction'
process.env.RISK_ASSESSMENT_FUNCTION = 'RiskAssessmentFunction'
process.env.CONTRACT_REVIEW_FUNCTION = 'ContractReviewFunction'
process.env.REPORT_JOB_FUNCTION = 'ReportJobFunction'

jest.mock('@strands-agents/sdk', () => ({
  Agent: jest.fn(),
  BedrockModel: jest.fn().mockImplementation(() => ({})),
  tool: jest.fn().mockImplementation((...args: unknown[]) => args[0] as Record<string, unknown>),
}))

const startReportJob = jest.fn<(functionName: string, request: unknown) => Promise<void>>()
jest.mock('../../lib/report-job-client.js', () => ({ startReportJob }))

const specialistHandler = async () => ({ response: 'Canned analysis' })

import { handler } from './coordinator.js'

const usedCarWithJob = {
  purchase: { category: 'used-car', valueUsd: 18_000 },
  mock: true,
  job: { durationSeconds: 60 },
}

describe('Step 08 coordinator, long-running job', () => {
  let runner: LocalDurableTestRunner

  beforeAll(async () => {
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: true })
  })

  afterAll(async () => {
    await LocalDurableTestRunner.teardownTestEnvironment()
  })

  beforeEach(() => {
    startReportJob.mockReset()
    startReportJob.mockResolvedValue(undefined)
    runner = new LocalDurableTestRunner({ handlerFunction: handler })
    runner
      .registerFunction('PriceResearchFunction', specialistHandler)
      .registerFunction('FinancingFunction', specialistHandler)
      .registerFunction('DeliveryFunction', specialistHandler)
      .registerFunction('RiskAssessmentFunction', specialistHandler)
      .registerFunction('ContractReviewFunction', specialistHandler)
  })

  afterEach(async () => {
    await runner.reset()
  })

  it('should start the job with the callback ID, suspend, and finish with the report', async () => {
    const result = runner.run({ payload: usedCarWithJob })

    const reportCallback = await runner.getOperation('vehicle-history-report')
    const callbackDetails = await reportCallback.waitForData()
    await callbackDetails.sendCallbackSuccess(JSON.stringify({
      reportId: 'vh-test', owners: 2, accidents: 1, odometerVerified: true, titleStatus: 'clean',
    }))

    const output = await result
    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult()).toMatchObject({
      status: 'completed',
      job: { status: 'completed', accidents: 1, titleStatus: 'clean' },
    })
    expect(startReportJob).toHaveBeenCalledTimes(1)
    expect(startReportJob).toHaveBeenCalledWith('ReportJobFunction', expect.objectContaining({
      callbackId: expect.any(String),
      durationSeconds: 60,
    }))
  })

  it('should degrade and still complete when the job fails the callback', async () => {
    const result = runner.run({ payload: usedCarWithJob })

    const reportCallback = await runner.getOperation('vehicle-history-report')
    const callbackDetails = await reportCallback.waitForData()
    await callbackDetails.sendCallbackFailure({ ErrorType: 'ReportJobError', ErrorMessage: 'Provider unavailable' })

    const output = await result
    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult().job.status).not.toBe('completed')
    expect(output.getResult().recommendation).toContain('Vehicle history unavailable')
  })

  it('should skip the job when none is requested', async () => {
    const output = await runner.run({ payload: { purchase: { category: 'used-car', valueUsd: 18_000 }, mock: true } })

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult().job).toEqual({ status: 'skipped' })
    expect(startReportJob).not.toHaveBeenCalled()
  })
})
