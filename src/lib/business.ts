/**
 * Business context for the purchasing workflow (steps 14 and 15).
 *
 * The purchase category and value are the dimensions the fleet queries group by.
 * They travel in the execution input, so the telemetry plugin can put them in
 * every execution record.
 */

import { z } from 'zod'

export const PURCHASE_CATEGORIES = [
  'used-car',
  'new-car',
  'laptop',
  'furniture',
  'software-subscription',
  'equipment-lease',
] as const

export const SPECIALIST_NAMES = [
  'price-research',
  'financing',
  'delivery',
  'risk-assessment',
  'contract-review',
] as const

export type SpecialistName = (typeof SPECIALIST_NAMES)[number]
export type PurchaseCategory = (typeof PURCHASE_CATEGORIES)[number]

export const purchaseSchema = z.object({
  category: z.enum(PURCHASE_CATEGORIES),
  valueUsd: z.number().positive(),
})

export type Purchase = z.infer<typeof purchaseSchema>

/** Fault injection for demos: make one specialist fail or run slowly. */
export const simulateSchema = z.object({
  specialist: z.enum(SPECIALIST_NAMES),
  mode: z.enum(['fail', 'slow']),
  slowMs: z.number().int().positive().max(45_000).default(15_000),
})

export type Simulate = z.infer<typeof simulateSchema>

/** Risk assessment is mandatory above this purchase value. */
export const RISK_REQUIRED_ABOVE_USD = 10_000

export type ValueBand = 'under-1k' | '1k-5k' | '5k-20k' | 'over-20k'

export function valueBand(valueUsd: number): ValueBand {
  if (valueUsd < 1_000) return 'under-1k'
  if (valueUsd < 5_000) return '1k-5k'
  if (valueUsd < 20_000) return '5k-20k'
  return 'over-20k'
}

const PHYSICAL_CATEGORIES: PurchaseCategory[] = ['used-car', 'new-car', 'laptop', 'furniture', 'equipment-lease']

/** Rule-based specialist selection. Mock runs use this instead of the planning agent. */
export function selectSpecialists(purchase: Purchase): SpecialistName[] {
  const selected: SpecialistName[] = ['price-research']
  if (purchase.valueUsd > 5_000) selected.push('financing')
  if (PHYSICAL_CATEGORIES.includes(purchase.category)) selected.push('delivery')
  if (purchase.valueUsd > RISK_REQUIRED_ABOVE_USD || purchase.category === 'used-car') selected.push('risk-assessment')
  if (purchase.category === 'software-subscription' || purchase.category === 'equipment-lease') selected.push('contract-review')
  return selected
}

export function describePurchase(purchase: Purchase): string {
  return `I want to buy a ${purchase.category.replace(/-/g, ' ')} for around $${purchase.valueUsd.toLocaleString('en-US')}`
}

/** Flat camelCase key per specialist, safe to use as a field path in Logs Insights. */
const SPECIALIST_KEYS: Record<SpecialistName, string> = {
  'price-research': 'priceResearch',
  financing: 'financing',
  delivery: 'delivery',
  'risk-assessment': 'riskAssessment',
  'contract-review': 'contractReview',
}

export const specialistKey = (name: SpecialistName): string => SPECIALIST_KEYS[name]

export const SPECIALIST_DISPLAY: Record<SpecialistName, string> = {
  'price-research': 'Price Research',
  financing: 'Financing',
  delivery: 'Delivery & Logistics',
  'risk-assessment': 'Risk Assessment',
  'contract-review': 'Contract Review',
}
