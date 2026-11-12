/**
 * Structured JSON logger for the specialists in step 14.
 *
 * Same shape as logger.ts, plus the OpenTelemetry trace ID taken from the X-Ray
 * trace header Lambda sets for each invocation. The coordinator's context.logger
 * records carry the same traceId, so one query on the trace ID returns the log
 * lines from every function in the execution.
 */

export interface TracedLogContext {
  handler: string
  requestId: string
}

type Level = 'INFO' | 'WARN' | 'ERROR'

/** X-Ray "Root=1-5759e988-bd862e3fe1be46a994272793;..." becomes the 32 hex character OTel trace ID. */
export function traceIdFromXrayHeader(header: string | undefined): string | undefined {
  const root = header?.match(/Root=1-([0-9a-f]{8})-([0-9a-f]{24})/)
  return root ? `${root[1]}${root[2]}` : undefined
}

function log(level: Level, ctx: TracedLogContext, event: string, data?: Record<string, unknown>): void {
  console.log(JSON.stringify({
    level,
    handler: ctx.handler,
    requestId: ctx.requestId,
    traceId: traceIdFromXrayHeader(process.env._X_AMZN_TRACE_ID),
    event,
    timestamp: new Date().toISOString(),
    ...data,
  }))
}

export function makeTracedLogger(ctx: TracedLogContext) {
  return {
    info: (event: string, data?: Record<string, unknown>) => log('INFO', ctx, event, data),
    warn: (event: string, data?: Record<string, unknown>) => log('WARN', ctx, event, data),
    error: (event: string, data?: Record<string, unknown>) => log('ERROR', ctx, event, data),
  }
}
