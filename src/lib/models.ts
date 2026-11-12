import { BedrockModel } from '@strands-agents/sdk'

// Model IDs are set by the SAM template via environment variables.
// The template prepends the global. prefix for cross-region inference.
// The coordinator and the risk assessment specialist use the advanced model
// (stronger reasoning). The other specialists use the standard model (faster,
// cheaper for routine tasks).
//
// Per-agent model selection happens in template.yaml: risk-assessment's
// SPECIALIST_MODEL_ID is set to global.${AdvancedSpecialistModelId} while the
// other specialists use global.${SpecialistModelId}. The code here just reads
// whatever the template provides.
export const COORDINATOR_MODEL = process.env.COORDINATOR_MODEL_ID
  ?? 'global.anthropic.claude-sonnet-5-5'

export const SPECIALIST_MODEL = process.env.SPECIALIST_MODEL_ID
  ?? 'global.anthropic.claude-haiku-5-5'

export const createModel = (modelId: string) =>
  new BedrockModel({ modelId })
