/**
 * The long-running vehicle history report. It heartbeats on the coordinator's
 * callback while it works, then completes the callback with the report, or fails it.
 *
 * durationSeconds pads the run so the demo walks the same code path in a minute
 * that a real report would take an hour to walk.
 */

import type { CallbackOutcome } from '../../lib/durable-callbacks.js'

export interface VehicleReport {
  reportId: string
  owners: number
  accidents: number
  odometerVerified: boolean
  titleStatus: 'clean' | 'salvage'
}

export interface JobConfig {
  callbackId: string
  purchase: { category: string; valueUsd: number }
  durationSeconds: number
  heartbeatIntervalSeconds: number
  simulate?: 'fail' | 'die'
}

export interface JobLogger {
  info(event: string, data?: Record<string, unknown>): void
  warn(event: string, data?: Record<string, unknown>): void
  error(event: string, data?: Record<string, unknown>): void
}

export interface JobDeps {
  heartbeat(callbackId: string): Promise<CallbackOutcome>
  complete(callbackId: string, payload: VehicleReport): Promise<CallbackOutcome>
  fail(callbackId: string, errorType: string, message: string): Promise<CallbackOutcome>
  sleep(milliseconds: number): Promise<void>
  logger: JobLogger
}

export type JobResult = 'completed' | 'failed' | 'abandoned' | 'died'

/** A report that depends only on the purchase, so the same purchase gets the same report. */
export function buildReport(purchase: { category: string; valueUsd: number }): VehicleReport {
  const seed = Math.floor(purchase.valueUsd)
  const accidents = seed % 7 === 0 ? 2 : seed % 5 === 0 ? 1 : 0
  return {
    reportId: `vh-${seed.toString(36)}`,
    owners: (seed % 4) + 1,
    accidents,
    odometerVerified: seed % 11 !== 0,
    titleStatus: accidents >= 2 ? 'salvage' : 'clean',
  }
}

export async function runJob(config: JobConfig, deps: JobDeps): Promise<JobResult> {
  const intervalMs = config.heartbeatIntervalSeconds * 1000
  let remainingMs = config.durationSeconds * 1000

  try {
    if ((await deps.heartbeat(config.callbackId)) === 'already-closed') {
      deps.logger.warn('job_callback_already_closed')
      return 'abandoned'
    }

    // The worker stops heartbeating and never reports back. The coordinator finds out
    // from the heartbeat timeout, not from this function.
    if (config.simulate === 'die') {
      deps.logger.error('job_died', { reason: 'simulated crash after first heartbeat' })
      return 'died'
    }

    while (remainingMs > 0) {
      const pauseMs = Math.min(intervalMs, remainingMs)
      await deps.sleep(pauseMs)
      remainingMs -= pauseMs

      if (config.simulate === 'fail') {
        throw new Error('Simulated report provider error')
      }
      if (remainingMs > 0 && (await deps.heartbeat(config.callbackId)) === 'already-closed') {
        deps.logger.warn('job_callback_closed_mid_run')
        return 'abandoned'
      }
    }

    const report = buildReport(config.purchase)
    const outcome = await deps.complete(config.callbackId, report)
    deps.logger.info('job_completed', { reportId: report.reportId, outcome })
    return 'completed'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    deps.logger.error('job_failed', { error: message })
    await deps.fail(config.callbackId, 'ReportJobError', message)
    return 'failed'
  }
}
