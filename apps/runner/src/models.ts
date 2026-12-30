// Everything about which model a session uses, in one place: the model of a turn, and the settings that keep the
// rest of the session (subagents, Claude Code's own background calls) on the models meant for it.
import { DEFAULT_AGENT_MODELS } from '@nooted/shared/agent-settings'
import type { Phase } from './agent.ts'

/** A project's models as a turn gets them: Nooted's choice, or a file's `model` when Nooted makes none. */
export type ProjectModels = { triageModel: string; workModel: string }

/** What Claude Code's own background calls use when the environment doesn't name a Sonnet model. */
const SONNET_MODEL_ID = 'claude-sonnet-5-6'

const isHaiku = (model: string) => /haiku/i.test(model)

/**
 * The models to use: what Nooted says (null from a server that says nothing), over a file's `model`. A file's
 * value that isn't used comes back as `unused`, with why.
 */
export function chooseModels(nooted: ProjectModels | null | undefined, file: string | undefined): { models: ProjectModels; unused: string | null } {
  if (nooted) return { models: nooted, unused: file ? 'the models are chosen in Nooted' : null }
  if (file && isHaiku(file)) return { models: DEFAULT_AGENT_MODELS, unused: 'no session runs on Haiku' }
  return { models: file ? { triageModel: file, workModel: file } : DEFAULT_AGENT_MODELS, unused: null }
}

/**
 * The model of a turn (none for Haiku, or without models), and the settings of every session: all subagents run on
 * Sonnet whatever their definitions or the model say, and the `haiku` alias, which background calls use, means
 * Sonnet. No forks, which would run on the session's own model, and no background tasks, which would outlive the
 * turn. `env` goes into the process environment and `settings` (the value of `--settings`) over the user's and the
 * repo's settings files.
 */
export function modelSetup(phase: Phase, models: ProjectModels | undefined, base: NodeJS.ProcessEnv = process.env) {
  const wanted = phase === 'implementing' ? models?.workModel : models?.triageModel
  const sonnet = base.ANTHROPIC_DEFAULT_SONNET_MODEL || SONNET_MODEL_ID
  const env: Record<string, string> = {
    CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet',
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: sonnet,
    // The deprecated name of the same, in case somebody's settings still have it.
    ANTHROPIC_SMALL_FAST_MODEL: sonnet,
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_FORK_SUBAGENT: '0',
  }
  return { model: wanted && !isHaiku(wanted) ? wanted : undefined, env, settings: JSON.stringify({ env }) }
}
