// What an admin decides about the agent in Nooted: whether it may start new work, and which model does which part.

export const AGENT_MODELS = ['sonnet', 'opus'] as const

export type AgentModel = (typeof AGENT_MODELS)[number]

export function isAgentModel(v: unknown): v is AgentModel {
  return typeof v === 'string' && (AGENT_MODELS as readonly string[]).includes(v)
}

export interface AgentModels {
  /** For steps before work starts. */
  triageModel: AgentModel
  /** For steps from In progress on. */
  workModel: AgentModel
}

export const DEFAULT_AGENT_MODELS: AgentModels = { triageModel: 'sonnet', workModel: 'opus' }

/** What the runner learns about a project with every poll. */
export interface AgentSettings extends AgentModels {
  paused: boolean
}
