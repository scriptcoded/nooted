import { goCost } from './go.ts'
import type { LogSink } from './log.ts'
import { goSetup, modelSetup, type ProjectModels } from './models.ts'
import type { RunResult, Spawner } from './spawn.ts'
import { jsonLines, parseRateLimitEvent, type UsageWindows } from './usage.ts'

/**
 * Headless Claude Code driver. One call = one turn (`claude -p`).
 *
 * Verified against `claude --help` (2.1.332): -p/--print, --output-format stream-json
 * --verbose,
 * --session-id <uuid>, --resume <id>, --append-system-prompt, --mcp-config,
 * --strict-mcp-config, --permission-mode dontAsk, --allowedTools,
 * --disallowedTools, --tools, --model, --max-budget-usd, --settings.
 *
 * - `--max-budget-usd` is documented as "Maximum dollar amount to spend on API
 *   calls (only works with --print)": it applies to ONE invocation, not to a
 *   resumed session as a whole. The caller passes the request's REMAINING
 *   allowance each turn and keeps the cumulative total itself.
 * - `--tools` restricts which built-in tools exist at all, so an `allow` rule in
 *   the user's own settings cannot resurrect Edit/Write in read-only phases.
 *   Deny rules also win over allow rules.
 * - MCP config: `{"mcpServers":{"nooted":{"type":"http","url":...}}}` (the
 *   `type: "http"` transport name is the one `claude mcp add --transport http`
 *   uses). With --strict-mcp-config nothing else is loaded.
 * - Permission patterns: `Tool`, `Bash(prefix:*)`, `Edit(path)` (gitignore-style
 *   path relative to the cwd). Path scoping of Edit/Write is used for `init`;
 *   it could not be exercised without a model call, so the caller of `init`
 *   MUST still check `git status` afterwards for files other than
 *   NOOTED.md and .nooted/.
 * - `--settings` outranks the user's and the repo's settings files, so its `env`
 *   holds there too; see models.ts for what keeps a session away from Haiku.
 * - On OpenCode Go (`TurnInput.go`) the same Claude Code runs with another address, the Go key and a settings
 *   folder of the runner's own. --max-budget-usd is left out, since Claude Code would price Go's models wrongly;
 *   the cost is counted here from the tokens.
 * - Not passed: --setting-sources. The user's own settings (and their
 *   permission allow rules) still load; the hard limits come from --tools and
 *   the deny list.
 */

export type Phase = 'triage' | 'discussion' | 'implementing' | 'init'

export type ToolPolicy = {
  /** Built-in tools available at all (--tools). */
  tools: string[]
  allowed: string[]
  disallowed: string[]
}

export const SESSION_TOOLS = ['mcp__nooted__read_request', 'mcp__nooted__comment', 'mcp__nooted__screenshot']

const READ_ONLY_SHELL = [
  'Bash(git log:*)',
  'Bash(git diff:*)',
  'Bash(git status:*)',
  'Bash(git show:*)',
  'Bash(ls:*)',
  'Bash(cat:*)',
]

const DEV_SHELL = [
  'Bash(pnpm:*)',
  'Bash(npm:*)',
  'Bash(node:*)',
  'Bash(npx:*)',
  'Bash(git add:*)',
  'Bash(git status:*)',
  'Bash(git diff:*)',
  'Bash(git log:*)',
  'Bash(git show:*)',
  'Bash(ls:*)',
  'Bash(cat:*)',
]

/** Denied in every phase (deny beats allow). */
export const ALWAYS_DISALLOWED = [
  'Bash(git push:*)',
  'Bash(git remote:*)',
  'Bash(git config:*)',
  'Bash(wt:*)',
  'Bash(gh:*)',
  'Bash(ssh:*)',
  'Bash(scp:*)',
  'Bash(curl:*)',
  'Bash(wget:*)',
  'Bash(npm publish:*)',
  'Bash(pnpm publish:*)',
  'WebFetch',
  'WebSearch',
]

export function toolPolicy(phase: Phase): ToolPolicy {
  switch (phase) {
    case 'triage':
    case 'discussion':
      return {
        tools: ['Read', 'Grep', 'Glob', 'Bash'],
        allowed: ['Read', 'Grep', 'Glob', ...READ_ONLY_SHELL, ...SESSION_TOOLS],
        disallowed: [...ALWAYS_DISALLOWED, 'Edit', 'Write', 'NotebookEdit'],
      }
    case 'implementing':
      // Agent: it may hand parts of the work to subagents, which are under the same denials.
      return {
        tools: ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write', 'Agent'],
        allowed: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Agent', ...DEV_SHELL, ...SESSION_TOOLS],
        disallowed: [...ALWAYS_DISALLOWED, 'NotebookEdit'],
      }
    case 'init':
      return {
        tools: ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write'],
        allowed: [
          'Read',
          'Grep',
          'Glob',
          ...READ_ONLY_SHELL,
          'Edit(NOOTED.md)',
          'Write(NOOTED.md)',
          'Edit(.nooted/preview.yml)',
          'Write(.nooted/preview.yml)',
          'Edit(.nooted/runner.yml)',
          'Write(.nooted/runner.yml)',
        ],
        disallowed: [...ALWAYS_DISALLOWED, 'NotebookEdit'],
      }
  }
}

// Variables claude itself needs to authenticate; they match the secret-ish
// pattern but must survive. ANTHROPIC_* (API key, auth token, base URL, ...)
// and CLAUDE_* (e.g. CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`), plus
// cloud-provider credentials when claude is run through Bedrock/Vertex/Foundry.
const AUTH_EXCEPTIONS = /^(ANTHROPIC_|CLAUDE_|AWS_|GOOGLE_APPLICATION_CREDENTIALS$|CLOUD_ML_|ANTHROPIC_FOUNDRY_)/
const ALWAYS_REMOVED = new Set([
  'SSH_AUTH_SOCK',
  'SSH_AGENT_PID',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GITLAB_TOKEN',
  'NPM_TOKEN',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  // Only the runner says which host a preview has (through `extra`).
  'NOOTED_PREVIEW_HOST',
])
const SECRETISH = /(TOKEN|SECRET|PASSWORD|API_KEY)/i
// What must not come along to OpenCode Go: every Claude sign-in and whatever would send the work somewhere else.
const NOT_ON_GO = /^(ANTHROPIC_|AWS_|CLOUD_ML_|CLAUDE_CODE_(OAUTH|API_KEY|USE_|CLIENT_)|CLAUDE_CONFIG_DIR$|GOOGLE_APPLICATION_CREDENTIALS$)/

/** A turn on OpenCode Go: the key, and the settings folder of Go sessions. */
export type GoTurn = { key: string; configDir: string }

/**
 * Environment for the agent process: base env minus credentials, plus settings
 * that make git fail rather than prompt or authenticate. `extra` (the isolation
 * env: NOOTED_PORT, NOOTED_SLOT, ...) is applied after the base, and the model
 * settings last, so that neither replaces them. With `go`, no Claude sign-in is passed on, only the Go key.
 */
export function agentEnv(base: NodeJS.ProcessEnv = process.env, extra: Record<string, string> = {}, go?: GoTurn & { env: Record<string, string> }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue
    if (ALWAYS_REMOVED.has(k)) continue
    if (go && NOT_ON_GO.test(k)) continue
    // GIT_CONFIG_* from the parent could re-add a credential helper; replaced below.
    if (k === 'GIT_CONFIG_COUNT' || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(k) || k === 'GIT_CONFIG_GLOBAL' || k === 'GIT_CONFIG_SYSTEM') continue
    if (SECRETISH.test(k) && !AUTH_EXCEPTIONS.test(k)) continue
    env[k] = v
  }
  Object.assign(env, {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/bin/false',
    SSH_ASKPASS: '/bin/false',
    GIT_SSH_COMMAND: '/bin/false',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'core.hooksPath',
    GIT_CONFIG_VALUE_1: '/dev/null',
  })
  // On Claude the model settings are the same in every phase.
  if (go) Object.assign(env, extra, go.env, { ANTHROPIC_AUTH_TOKEN: go.key, CLAUDE_CONFIG_DIR: go.configDir })
  else Object.assign(env, extra, modelSetup('triage', undefined, base).env)
  return env
}

export type TurnInput = {
  phase: Phase
  cwd: string
  /** A UUID. Used as --session-id on the first turn and --resume afterwards. */
  sessionId: string
  resume: boolean
  prompt: string
  appendSystemPrompt: string
  /** Per-session MCP endpoint URL including its secret; omit for init (no MCP servers at all). */
  toolUrl?: string
  /** The project's models; the phase says which one. Left out, the user's own default. */
  models?: ProjectModels
  timeoutMs: number
  /** Remaining allowance for THIS invocation (the flag is per invocation). */
  budgetUsd?: number
  logTo?: LogSink
  /** Extra env for the agent (NOOTED_PORT, NOOTED_SLOT, NOOTED_ITEM). */
  env?: Record<string, string>
  /** Set to run on OpenCode Go; `models` then names Go models. */
  go?: GoTurn
}

export type TurnResult = (
  | { ok: true; text: string; costUsd: number; sessionId: string; numTurns?: number }
  | { ok: false; reason: 'timeout' | 'error' | 'budget'; message: string; costUsd: number }
) & {
  /** The plan's usage as the turn's output last gave it, when it did. */
  usage?: UsageWindows
}

export type AgentDriver = { runTurn(input: TurnInput): Promise<TurnResult> }

/** The real driver can also kill every in-flight `claude` turn (graceful shutdown); aborted turns resolve as `{ ok: false, reason: 'error', message: 'aborted' }`. */
export type AbortableAgentDriver = AgentDriver & { abortAll(): void }

export function mcpConfig(toolUrl: string | undefined): string {
  return JSON.stringify({ mcpServers: toolUrl ? { nooted: { type: 'http', url: toolUrl } } : {} })
}

export function buildArgs(input: TurnInput, baseEnv: NodeJS.ProcessEnv = process.env): string[] {
  const policy = toolPolicy(input.phase)
  const args = ['-p', input.prompt, '--output-format', 'stream-json', '--verbose']
  args.push(input.resume ? '--resume' : '--session-id', input.sessionId)
  args.push('--append-system-prompt', input.appendSystemPrompt)
  args.push('--mcp-config', mcpConfig(input.toolUrl), '--strict-mcp-config')
  args.push('--permission-mode', 'dontAsk')
  args.push('--tools', policy.tools.join(','))
  // Single comma-separated value each: the options are variadic and would swallow later args otherwise.
  args.push('--allowedTools', policy.allowed.join(','))
  args.push('--disallowedTools', policy.disallowed.join(','))
  const { model, settings } = input.go ? goSetup(input.phase, input.models) : modelSetup(input.phase, input.models, baseEnv)
  if (model) args.push('--model', model)
  args.push('--settings', settings)
  if (input.budgetUsd !== undefined && !input.go) args.push('--max-budget-usd', String(Math.max(0.01, input.budgetUsd)))
  return args
}

type Parsed = { isError: boolean; subtype: string; text: string; sessionId: string | null; cost: number | null; numTurns?: number }

/** The last `result` line of the stream. */
function parseResult(o: Record<string, unknown> | undefined): Parsed | null {
  if (!o) return null
  const cost = typeof o.total_cost_usd === 'number' ? o.total_cost_usd : typeof o.cost_usd === 'number' ? o.cost_usd : null
  return {
    isError: o.is_error === true || (typeof o.subtype === 'string' && o.subtype.startsWith('error')),
    subtype: typeof o.subtype === 'string' ? o.subtype : '',
    text: typeof o.result === 'string' ? o.result : '',
    sessionId: typeof o.session_id === 'string' ? o.session_id : null,
    cost,
    numTurns: typeof o.num_turns === 'number' ? o.num_turns : undefined,
  }
}

export function createAgentDriver(deps: {
  spawner: Spawner
  log?: { info(m: string): void; warn(m: string): void; error(m: string): void }
  /** Path or name of the claude binary; tests pass a stub. */
  binary?: string
  /** Base environment to scrub (default process.env). */
  baseEnv?: NodeJS.ProcessEnv
  /** The clock of Go's peak hours (default Date.now). */
  now?: () => number
}): AbortableAgentDriver {
  const now = deps.now ?? Date.now
  const binary = deps.binary ?? 'claude'
  const inflight = new Set<AbortController>()
  const driver: AbortableAgentDriver = {
    abortAll() {
      for (const c of inflight) c.abort()
    },
    async runTurn(input) {
      const args = buildArgs(input, deps.baseEnv ?? process.env)
      const controller = new AbortController()
      inflight.add(controller)
      let r
      const startedAt = now()
      try {
        r = await deps.spawner.run(binary, args, {
          cwd: input.cwd,
          env: agentEnv(deps.baseEnv ?? process.env, input.env, input.go ? { ...input.go, env: goSetup(input.phase, input.models).env } : undefined),
          timeoutMs: input.timeoutMs,
          signal: controller.signal,
        })
      } catch (e) {
        return { ok: false, reason: 'error', message: `could not run claude: ${(e as Error).message}`, costUsd: 0 }
      } finally {
        inflight.delete(controller)
      }
      const messages = jsonLines(r.stdout)
      const result = messages.findLast((m) => m.type === 'result')
      // The whole stream holds every file the agent read, so the log gets the outcome only.
      input.logTo?.write(`${r.stderr}${result ? JSON.stringify(result) : r.stdout.slice(-4000)}\n`)
      input.logTo?.end?.()
      const figures = messages.findLast((m) => m.type === 'rate_limit_event' && parseRateLimitEvent(m))
      const parsed = parseResult(result)
      const done = outcome(input, r, parsed, controller.signal.aborted)
      // Go's figures are read from OpenCode, not from here.
      if (input.go) return { ...done, costUsd: goCost(messages, startedAt, now()) }
      return { ...done, ...(figures ? { usage: parseRateLimitEvent(figures)! } : {}) }
    },
  }

  function outcome(input: TurnInput, r: RunResult, parsed: Parsed | null, aborted: boolean): TurnResult {
    if (aborted) return { ok: false, reason: 'error', message: 'aborted', costUsd: parsed?.cost ?? 0 }
    const cost = parsed?.cost ?? 0
    if (parsed && parsed.cost === null && !input.go) deps.log?.warn('claude result had no cost field; counting 0')
    if (r.timedOut) return { ok: false, reason: 'timeout', message: `turn exceeded ${input.timeoutMs} ms`, costUsd: cost }
    if (!parsed) {
      return { ok: false, reason: 'error', message: `unparseable claude output (exit ${r.code}): ${(r.stderr || r.stdout).slice(0, 500)}`, costUsd: 0 }
    }
    if (/budget/i.test(parsed.subtype)) {
      return { ok: false, reason: 'budget', message: parsed.text || parsed.subtype, costUsd: cost }
    }
    if (parsed.isError || r.code !== 0) {
      return { ok: false, reason: 'error', message: parsed.text || parsed.subtype || `claude exited ${r.code}: ${r.stderr.slice(0, 500)}`, costUsd: cost }
    }
    return { ok: true, text: parsed.text, costUsd: cost, sessionId: parsed.sessionId ?? input.sessionId, numTurns: parsed.numTurns }
  }

  return driver
}
