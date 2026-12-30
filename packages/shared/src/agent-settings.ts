// What an admin decides about the agent in Nooted: whether it may start new work, and which model does which part.

export const AGENT_MODELS = ['sonnet', 'opus'] as const

export type AgentModel = (typeof AGENT_MODELS)[number]

export function isAgentModel(v: unknown): v is AgentModel {
  return typeof v === 'string' && (AGENT_MODELS as readonly string[]).includes(v)
}

export const AGENT_PROVIDERS = ['claude', 'opencode_go'] as const

/** Whose plan the agent works on: Claude, or OpenCode Go (Claude Code pointed at another address). */
export type AgentProvider = (typeof AGENT_PROVIDERS)[number]

export function isAgentProvider(v: unknown): v is AgentProvider {
  return typeof v === 'string' && (AGENT_PROVIDERS as readonly string[]).includes(v)
}

export const DEFAULT_PROVIDER: AgentProvider = 'opencode_go'

/**
 * The OpenCode Go models a project can choose, with Go's list prices in dollars per million tokens (checked
 * 2026-12-30, opencode.ai/inference/go/v1/models). `peak`: twice the price Monday to Friday 01-04 and 06-10 UTC.
 * A model must take images, for the screenshots.
 */
export const GO_MODELS = [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', price: { input: 0.15, cacheRead: 0.003, output: 0.6 }, peak: true }] as const

export type GoModel = (typeof GO_MODELS)[number]['id']

export const GO_MODEL_IDS = GO_MODELS.map((m) => m.id) as [GoModel, ...GoModel[]]

export function isGoModel(v: unknown): v is GoModel {
  return typeof v === 'string' && (GO_MODEL_IDS as string[]).includes(v)
}

export interface GoModels {
  goTriageModel: GoModel
  goWorkModel: GoModel
}

export const DEFAULT_GO_MODELS: GoModels = { goTriageModel: 'deepseek-v4.1-flash', goWorkModel: 'deepseek-v4.1-flash' }

export interface AgentModels {
  /** For steps before work starts. */
  triageModel: AgentModel
  /** For steps from In progress on. */
  workModel: AgentModel
}

export const DEFAULT_AGENT_MODELS: AgentModels = { triageModel: 'sonnet', workModel: 'opus' }

/** What the runner learns about a project with every poll. */
export interface AgentSettings extends AgentModels, Partial<GoModels> {
  paused: boolean
  /** Left out by a server that knows of Claude only. The Go models and claudeItems come with it. */
  provider?: AgentProvider
  /** The requests of a project on Go that an admin has continued with Claude. */
  claudeItems?: string[]
}
