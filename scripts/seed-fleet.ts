#!/usr/bin/env npx tsx
/**
 * Seeds the step 14 coordinator with a fleet of mock purchasing executions.
 *
 *   npx tsx scripts/seed-fleet.ts --count 200 --concurrency 12
 *   npx tsx scripts/seed-fleet.ts --count 60 --incident
 *   npx tsx scripts/seed-fleet.ts --count 80 --with-jobs    # used cars also run the long-running job (step 08)
 *
 * Every execution is a real durable execution: real checkpoints, real invokes of
 * the five specialist functions, real spans and telemetry records. Only the model
 * calls are replaced (mock: true), so a few hundred executions take a few minutes
 * and cost almost nothing.
 *
 * Normal traffic has a low background rate of specialist failures and slow runs.
 * --incident makes the risk assessment specialist fail on every execution after
 * the first 40 percent, which fails every purchase above the risk limit and trips
 * the CloudWatch alarm.
 */

import { parseArgs } from 'node:util'
import { randomBytes } from 'node:crypto'
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda'
import { selectSpecialists, type PurchaseCategory, type SpecialistName } from '../src/lib/business.js'

const { values } = parseArgs({
  options: {
    count: { type: 'string', default: '200' },
    concurrency: { type: 'string', default: '12' },
    seed: { type: 'string', default: '2026' },
    stack: { type: 'string', default: process.env.STACK ?? 'observable-agents' },
    incident: { type: 'boolean', default: false },
    'with-jobs': { type: 'boolean', default: false },
  },
})

const count = Number(values.count)
const concurrency = Number(values.concurrency)
const withJobs = values['with-jobs'] === true
const functionName = `${values.stack}-${withJobs ? '08-job-coordinator' : '14-business-context-coordinator'}:live`
const runId = Date.now().toString(36)
const lambda = new LambdaClient({})

// Lambda's own sampling traces 1 request per second plus 5 percent of the rest, and ignores
// X-Ray sampling rules. A seeded fleet starts several executions per second, so without this
// a third of them, failures included, would have no trace. Lambda honours an upstream
// decision, so every invoke carries a new trace ID with Sampled=1.
lambda.middlewareStack.add((next) => async (args) => {
  const request = args.request as { headers: Record<string, string> }
  const traceId = `1-${Math.floor(Date.now() / 1000).toString(16)}-${randomBytes(12).toString('hex')}`
  request.headers['X-Amzn-Trace-Id'] = `Root=${traceId};Sampled=1`
  return next(args)
}, { step: 'build', name: 'sampledTraceHeader' })

// Deterministic pseudo-random numbers so a fleet can be reproduced.
function mulberry32(seed: number) {
  let state = seed
  return () => {
    state |= 0
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const random = mulberry32(Number(values.seed))

const CATEGORY_MIX: { category: PurchaseCategory; weight: number; min: number; max: number }[] = [
  { category: 'laptop', weight: 28, min: 600, max: 3_500 },
  { category: 'furniture', weight: 14, min: 200, max: 4_000 },
  { category: 'software-subscription', weight: 16, min: 300, max: 9_000 },
  { category: 'used-car', weight: 18, min: 4_000, max: 28_000 },
  { category: 'new-car', weight: 10, min: 22_000, max: 70_000 },
  { category: 'equipment-lease', weight: 14, min: 3_000, max: 60_000 },
]

function pickCategory() {
  const total = CATEGORY_MIX.reduce((sum, entry) => sum + entry.weight, 0)
  let roll = random() * total
  for (const entry of CATEGORY_MIX) {
    roll -= entry.weight
    if (roll <= 0) return entry
  }
  return CATEGORY_MIX[0]
}

interface FleetRequest {
  purchase: { category: PurchaseCategory; valueUsd: number }
  mock: true
  simulate?: { specialist: SpecialistName; mode: 'fail' | 'slow'; slowMs?: number }
  job?: { durationSeconds: number; heartbeatTimeoutSeconds: number; heartbeatIntervalSeconds: number; simulate?: 'fail' | 'die' }
}

/** Used cars ask for the long-running vehicle history report. A few jobs fail or die. */
function buildJob(): FleetRequest['job'] {
  const roll = random()
  return {
    durationSeconds: 15 + Math.floor(random() * 25),
    heartbeatTimeoutSeconds: 60,
    heartbeatIntervalSeconds: 15,
    simulate: roll < 0.06 ? 'fail' : roll < 0.10 ? 'die' : undefined,
  }
}

function buildRequest(index: number): FleetRequest {
  const request = buildBaseRequest(index)
  if (withJobs && request.purchase.category === 'used-car') request.job = buildJob()
  return request
}

function buildBaseRequest(index: number): FleetRequest {
  const entry = pickCategory()
  const valueUsd = Math.round(entry.min + random() * (entry.max - entry.min))
  const purchase = { category: entry.category, valueUsd }
  const selected = selectSpecialists(purchase)

  const inIncident = values.incident && index >= Math.floor(count * 0.4)
  if (inIncident && selected.includes('risk-assessment')) {
    return { purchase, mock: true, simulate: { specialist: 'risk-assessment', mode: 'fail' } }
  }

  // Background noise: a few percent of specialist calls fail or run slowly.
  const roll = random()
  const specialist = selected[Math.floor(random() * selected.length)]
  if (roll < 0.04) return { purchase, mock: true, simulate: { specialist, mode: 'fail' } }
  if (roll < 0.08) return { purchase, mock: true, simulate: { specialist, mode: 'slow', slowMs: 15_000 } }
  return { purchase, mock: true }
}

async function invoke(index: number): Promise<{ ok: boolean; request: FleetRequest }> {
  const request = buildRequest(index)
  try {
    await lambda.send(new InvokeCommand({
      FunctionName: functionName,
      InvocationType: 'Event',
      DurableExecutionName: `fleet-${runId}-${index}`,
      Payload: Buffer.from(JSON.stringify(request)),
    }))
    return { ok: true, request }
  } catch (error) {
    console.error(`Invoke ${index} failed: ${error instanceof Error ? error.message : String(error)}`)
    return { ok: false, request }
  }
}

async function main() {
  console.log(`Seeding ${count} executions into ${functionName} (concurrency ${concurrency}${values.incident ? ', incident' : ''})`)
  const summary = { started: 0, failedToStart: 0, byCategory: {} as Record<string, number>, simulated: 0 }
  let next = 0

  async function worker() {
    while (next < count) {
      const index = next++
      const result = await invoke(index)
      if (result.ok) {
        summary.started++
        summary.byCategory[result.request.purchase.category] = (summary.byCategory[result.request.purchase.category] ?? 0) + 1
        if (result.request.simulate) summary.simulated++
      } else {
        summary.failedToStart++
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker))
  console.log(JSON.stringify(summary, null, 2))
  console.log(`Run id ${runId}. Executions finish within a few minutes. Records land in /${values.stack}/durable-execution-telemetry.`)
  if (summary.failedToStart > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
