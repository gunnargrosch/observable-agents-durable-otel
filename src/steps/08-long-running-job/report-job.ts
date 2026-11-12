/**
 * Entry point of the report job. A Lambda function that does what a container task
 * would do for a job that runs for an hour: heartbeat on the coordinator's callback
 * while working, then complete or fail it.
 *
 * It starts its span as a child of the coordinator's span (the traceparent comes in
 * the event), so the job shows up inside the execution's trace.
 */

import { context as otelContext, trace } from '@opentelemetry/api'
import { z } from 'zod'
import { completeCallback, failCallback, heartbeatCallback } from '../../lib/durable-callbacks.js'
import { parseTraceparent } from '../../lib/trace-context.js'
import { makeTracedLogger } from '../../lib/traced-logger.js'
import { runJob, type JobResult } from './job.js'

const reportJobEventSchema = z.object({
  callbackId: z.string().min(1),
  purchase: z.object({ category: z.string(), valueUsd: z.number().positive() }),
  durationSeconds: z.number().int().min(1).max(840),
  heartbeatIntervalSeconds: z.number().int().min(1).max(300).default(20),
  simulate: z.enum(['fail', 'die']).optional(),
  traceparent: z.string().optional(),
})

export const handler = async (rawEvent: unknown, lambdaContext: { awsRequestId: string }): Promise<{ result: JobResult }> => {
  const event = reportJobEventSchema.parse(rawEvent)
  const logger = makeTracedLogger({ handler: 'report-job', requestId: lambdaContext.awsRequestId })
  const tracer = trace.getTracer('report-job')

  const parent = parseTraceparent(event.traceparent)
  const parentContext = parent
    ? trace.setSpanContext(otelContext.active(), {
      traceId: parent.traceId,
      spanId: parent.spanId,
      traceFlags: parent.sampled ? 1 : 0,
      isRemote: true,
    })
    : otelContext.active()

  return tracer.startActiveSpan(
    'report-job',
    { attributes: { 'purchase.category': event.purchase.category, 'job.duration_seconds': event.durationSeconds } },
    parentContext,
    async (span) => {
      try {
        logger.info('job_started', { category: event.purchase.category, durationSeconds: event.durationSeconds, simulate: event.simulate })
        const result = await runJob(
          {
            callbackId: event.callbackId,
            purchase: event.purchase,
            durationSeconds: event.durationSeconds,
            heartbeatIntervalSeconds: event.heartbeatIntervalSeconds,
            simulate: event.simulate,
          },
          {
            heartbeat: heartbeatCallback,
            complete: completeCallback,
            fail: failCallback,
            sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
            logger,
          },
        )
        span.setAttribute('job.result', result)
        return { result }
      } finally {
        span.end()
      }
    },
  )
}
