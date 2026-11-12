import type { DurableInstrumentationPluginFactory } from '@aws/durable-execution-sdk-js'
import {
  createExecutionOtelPluginFactory,
  createInvocationOtelPluginFactory,
} from '@aws/durable-execution-sdk-js-otel'

/**
 * Selects the durable OpenTelemetry plugin from the OTEL_PLUGIN environment
 * variable, so the same handler code runs untraced, with the execution-centered
 * view, or with the invocation-centered view.
 *
 *   unset       no plugin
 *   execution   one Workflow span per durable execution, operations underneath
 *   invocation  one Invocation span per Lambda invocation, operations underneath
 */
export function loadOtelPlugins(): DurableInstrumentationPluginFactory[] {
  const mode = process.env.OTEL_PLUGIN
  if (!mode) return []
  if (mode === 'execution') return [createExecutionOtelPluginFactory()]
  if (mode === 'invocation') return [createInvocationOtelPluginFactory()]
  throw new Error(`Unknown OTEL_PLUGIN value: "${mode}". Use "execution" or "invocation".`)
}
