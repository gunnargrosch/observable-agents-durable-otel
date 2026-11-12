import { describe, it, expect, jest } from '@jest/globals'
import { buildReport, runJob, type JobDeps } from './job.js'

function makeDeps(overrides: Partial<JobDeps> = {}): JobDeps & {
  heartbeat: jest.Mock<JobDeps['heartbeat']>
  complete: jest.Mock<JobDeps['complete']>
  fail: jest.Mock<JobDeps['fail']>
} {
  return {
    heartbeat: jest.fn<JobDeps['heartbeat']>().mockResolvedValue('completed'),
    complete: jest.fn<JobDeps['complete']>().mockResolvedValue('completed'),
    fail: jest.fn<JobDeps['fail']>().mockResolvedValue('completed'),
    sleep: jest.fn<JobDeps['sleep']>().mockResolvedValue(undefined),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    ...overrides,
  } as ReturnType<typeof makeDeps>
}

const baseConfig = {
  callbackId: 'callback-1',
  purchase: { category: 'used-car', valueUsd: 18_000 },
  durationSeconds: 60,
  heartbeatIntervalSeconds: 20,
}

describe('runJob', () => {
  it('should heartbeat while working and complete the callback with the report', async () => {
    const deps = makeDeps()

    const result = await runJob(baseConfig, deps)

    expect(result).toBe('completed')
    // One heartbeat at the start and one after each of the first two intervals.
    expect(deps.heartbeat).toHaveBeenCalledTimes(3)
    expect(deps.complete).toHaveBeenCalledWith('callback-1', buildReport(baseConfig.purchase))
    expect(deps.fail).not.toHaveBeenCalled()
  })

  it('should stop without completing when the callback is already closed', async () => {
    const deps = makeDeps({ heartbeat: jest.fn<JobDeps['heartbeat']>().mockResolvedValue('already-closed') })

    const result = await runJob(baseConfig, deps)

    expect(result).toBe('abandoned')
    expect(deps.complete).not.toHaveBeenCalled()
  })

  it('should stop silently after the first heartbeat when it dies', async () => {
    const deps = makeDeps()

    const result = await runJob({ ...baseConfig, simulate: 'die' }, deps)

    expect(result).toBe('died')
    expect(deps.heartbeat).toHaveBeenCalledTimes(1)
    expect(deps.complete).not.toHaveBeenCalled()
    expect(deps.fail).not.toHaveBeenCalled()
  })

  it('should fail the callback with a ReportJobError when the job fails', async () => {
    const deps = makeDeps()

    const result = await runJob({ ...baseConfig, simulate: 'fail' }, deps)

    expect(result).toBe('failed')
    expect(deps.fail).toHaveBeenCalledWith('callback-1', 'ReportJobError', 'Simulated report provider error')
    expect(deps.complete).not.toHaveBeenCalled()
  })
})

describe('buildReport', () => {
  it('should return the same report for the same purchase', () => {
    expect(buildReport({ category: 'used-car', valueUsd: 18_000 })).toEqual(buildReport({ category: 'used-car', valueUsd: 18_000 }))
  })

  it('should mark a purchase with two accidents as a salvage title', () => {
    const report = buildReport({ category: 'used-car', valueUsd: 14 })
    expect(report.accidents).toBe(2)
    expect(report.titleStatus).toBe('salvage')
  })
})
