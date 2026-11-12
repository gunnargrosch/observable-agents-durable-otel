import { describe, it, expect } from '@jest/globals'
import {
  describePurchase,
  selectSpecialists,
  simulateSchema,
  specialistKey,
  valueBand,
} from './business.js'

describe('valueBand', () => {
  it('should put values on the band edges in the higher band', () => {
    expect(valueBand(999)).toBe('under-1k')
    expect(valueBand(1_000)).toBe('1k-5k')
    expect(valueBand(5_000)).toBe('5k-20k')
    expect(valueBand(20_000)).toBe('over-20k')
  })
})

describe('selectSpecialists', () => {
  it('should consult price research and delivery for a laptop', () => {
    expect(selectSpecialists({ category: 'laptop', valueUsd: 1_500 })).toEqual(['price-research', 'delivery'])
  })

  it('should consult all five specialists for an expensive used car lease-free purchase except contract review', () => {
    expect(selectSpecialists({ category: 'used-car', valueUsd: 18_000 })).toEqual([
      'price-research',
      'financing',
      'delivery',
      'risk-assessment',
    ])
  })

  it('should add contract review for a lease and skip delivery for a subscription', () => {
    expect(selectSpecialists({ category: 'equipment-lease', valueUsd: 30_000 })).toContain('contract-review')
    expect(selectSpecialists({ category: 'software-subscription', valueUsd: 2_000 })).not.toContain('delivery')
  })

  it('should always include price research', () => {
    expect(selectSpecialists({ category: 'furniture', valueUsd: 300 })).toContain('price-research')
  })
})

describe('specialistKey', () => {
  it('should return a camelCase key that is safe as a Logs Insights field path', () => {
    expect(specialistKey('risk-assessment')).toBe('riskAssessment')
    expect(specialistKey('price-research')).toBe('priceResearch')
  })
})

describe('simulateSchema', () => {
  it('should default the slow delay and reject an unknown specialist', () => {
    expect(simulateSchema.parse({ specialist: 'risk-assessment', mode: 'slow' }).slowMs).toBe(15_000)
    expect(() => simulateSchema.parse({ specialist: 'unknown', mode: 'fail' })).toThrow()
  })
})

describe('describePurchase', () => {
  it('should turn the category and value into a request sentence', () => {
    expect(describePurchase({ category: 'used-car', valueUsd: 18_000 })).toBe('I want to buy a used car for around $18,000')
  })
})
