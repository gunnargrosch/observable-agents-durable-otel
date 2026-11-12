/**
 * W3C trace context, so a worker outside the durable execution can join its trace.
 * The submitter passes a traceparent next to the callback ID. The worker starts its
 * span as a child of it.
 */
import { context, trace, TraceFlags } from '@opentelemetry/api'

const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/

/** The traceparent of the active span, falling back to the X-Ray header Lambda sets. */
export function currentTraceparent(): string | undefined {
  const spanContext = trace.getSpan(context.active())?.spanContext()
  if (spanContext && trace.isSpanContextValid(spanContext)) {
    const flags = (spanContext.traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED ? '01' : '00'
    return `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`
  }
  const xray = process.env._X_AMZN_TRACE_ID
  const root = xray?.match(/Root=1-([0-9a-f]{8})-([0-9a-f]{24})/)
  const parent = xray?.match(/Parent=([0-9a-f]{16})/)
  if (root && parent) {
    const sampled = xray?.includes('Sampled=1') ? '01' : '00'
    return `00-${root[1]}${root[2]}-${parent[1]}-${sampled}`
  }
  return undefined
}

export interface ParsedTraceparent {
  traceId: string
  spanId: string
  sampled: boolean
}

export function parseTraceparent(traceparent: string | undefined): ParsedTraceparent | undefined {
  const match = traceparent ? TRACEPARENT_PATTERN.exec(traceparent) : null
  if (!match?.[1] || !match[2] || !match[3]) return undefined
  return { traceId: match[1], spanId: match[2], sampled: (Number.parseInt(match[3], 16) & 1) === 1 }
}
