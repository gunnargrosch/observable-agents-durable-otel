import { jest, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals'

/**
 * Durable execution tests for the step 14 coordinator.
 *
 * Mock runs skip every model call, so these tests exercise the real workflow
 * (plan, parallel invokes, synthesize) and the business rules without Bedrock.
 */

import { LocalDurableTestRunner } from '@aws/durable-execution-sdk-js-testing'

process.env.COORDINATOR_MODEL_ID = 'test-model'
process.env.PRICE_RESEARCH_FUNCTION = 'PriceResearchFunction'
process.env.FINANCING_FUNCTION = 'FinancingFunction'
process.env.DELIVERY_FUNCTION = 'DeliveryFunction'
process.env.RISK_ASSESSMENT_FUNCTION = 'RiskAssessmentFunction'
process.env.CONTRACT_REVIEW_FUNCTION = 'ContractReviewFunction'

jest.mock('@strands-agents/sdk', () => ({
  Agent: jest.fn(),
  BedrockModel: jest.fn().mockImplementation(() => ({})),
  tool: jest.fn().mockImplementation((...args: unknown[]) => args[0] as Record<string, unknown>),
}))

interface SpecialistPayload {
  prompt: string
  mock: boolean
  simulate?: { mode: 'fail' | 'slow' }
}

const specialistHandler = async (event: SpecialistPayload) => {
  if (event.simulate?.mode === 'fail') throw new Error('Simulated failure')
  return { response: `Canned analysis (mock=${event.mock})` }
}

import { handler } from './coordinator.js'

describe('Step 14 coordinator, mock mode', () => {
  let runner: LocalDurableTestRunner

  beforeAll(async () => {
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: true })
  })

  afterAll(async () => {
    await LocalDurableTestRunner.teardownTestEnvironment()
  })

  beforeEach(() => {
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

  it('should complete a mock purchase and report a status per specialist', async () => {
    const output = await runner.run({
      payload: { purchase: { category: 'laptop', valueUsd: 1_500 }, mock: true },
    })

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult()).toMatchObject({
      status: 'completed',
      mock: true,
      purchase: { category: 'laptop', valueBand: '1k-5k' },
      specialists: {
        priceResearch: 'ok',
        delivery: 'ok',
        financing: 'skipped',
        riskAssessment: 'skipped',
        contractReview: 'skipped',
      },
    })
  })

  it('should degrade but still complete when risk assessment fails on a small purchase', async () => {
    const output = await runner.run({
      payload: {
        purchase: { category: 'used-car', valueUsd: 4_000 },
        mock: true,
        simulate: { specialist: 'risk-assessment', mode: 'fail' },
      },
    })

    expect(output.getStatus()).toBe('SUCCEEDED')
    expect(output.getResult().specialists.riskAssessment).toBe('failed')
    expect(output.getResult().recommendation).toContain('partial input')
  })

  it('should fail the execution when risk assessment fails on a purchase above the limit', async () => {
    const output = await runner.run({
      payload: {
        purchase: { category: 'used-car', valueUsd: 18_000 },
        mock: true,
        simulate: { specialist: 'risk-assessment', mode: 'fail' },
      },
    })

    expect(output.getStatus()).toBe('FAILED')
    expect(output.getError()?.errorType).toBe('RiskAssessmentRequiredError')
  })

  it('should reject input without a purchase', async () => {
    const output = await runner.run({ payload: { request: 'no purchase here', mock: true } })

    expect(output.getStatus()).toBe('FAILED')
  })
})
