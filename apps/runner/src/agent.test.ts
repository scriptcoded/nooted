import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { agentEnv, buildArgs, createAgentDriver, toolPolicy, type Phase, type TurnInput } from './agent.ts'
import { modelSetup } from './models.ts'
import { createSpawner } from './spawn.ts'

const spawner = createSpawner({ killGraceMs: 300 })
const SID = '11111111-2222-4333-8444-555555555555'

function stub(body: string): { binary: string; record: string } {
  const dir = mkdtempSync(join(tmpdir(), 'stub-claude-'))
  const record = join(dir, 'record.json')
  const binary = join(dir, 'claude')
  writeFileSync(
    binary,
    `#!/usr/bin/env node
const fs = require('fs')
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd() }))
${body}
`,
  )
  chmodSync(binary, 0o755)
  return { binary, record }
}
const rec = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as { argv: string[]; env: Record<string, string>; cwd: string }

const OK = `console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'hi', session_id: ${JSON.stringify(SID)}, total_cost_usd: 0.12, num_turns: 3 }))`

function input(over: Partial<TurnInput> = {}): TurnInput {
  return {
    phase: 'triage',
    cwd: tmpdir(),
    sessionId: SID,
    resume: false,
    prompt: 'do it',
    appendSystemPrompt: 'RULES',
    toolUrl: 'http://127.0.0.1:1234/s/secret',
    models: { triageModel: 'sonnet', workModel: 'opus' },
    timeoutMs: 10_000,
    budgetUsd: 1.5,
    ...over,
  }
}
const val = (argv: string[], flag: string): string => argv[argv.indexOf(flag) + 1] ?? ''

describe('toolPolicy', () => {
  it('triage/discussion are read-only with session tools', () => {
    for (const p of ['triage', 'discussion'] as Phase[]) {
      const t = toolPolicy(p)
      assert.ok(t.allowed.includes('mcp__nooted__comment') && t.allowed.includes('mcp__nooted__read_request') && t.allowed.includes('mcp__nooted__screenshot'))
      for (const w of ['Edit', 'Write', 'NotebookEdit']) {
        assert.ok(!t.allowed.includes(w) && !t.tools.includes(w))
        assert.ok(t.disallowed.includes(w))
      }
      assert.ok(t.allowed.includes('Bash(git log:*)'))
    }
  })
  it('implementing adds edit and dev commands but never commit or push', () => {
    const t = toolPolicy('implementing')
    assert.ok(t.allowed.includes('Edit') && t.allowed.includes('Write') && t.allowed.includes('Bash(pnpm:*)'))
    assert.ok(!t.allowed.some((a) => a.includes('git commit')))
    for (const d of ['Bash(git push:*)', 'Bash(gh:*)', 'Bash(wt:*)', 'Bash(curl:*)', 'WebFetch', 'WebSearch', 'Bash(npm publish:*)']) assert.ok(t.disallowed.includes(d), d)
  })
  it('init can write only the two files', () => {
    const t = toolPolicy('init')
    assert.ok(!t.allowed.includes('Edit') && !t.allowed.includes('Write'))
    assert.ok(t.allowed.includes('Write(NOOTED.md)') && t.allowed.includes('Edit(.nooted/preview.yml)'))
    assert.ok(!t.allowed.some((a) => a.startsWith('mcp__')))
  })
})

describe('agentEnv', () => {
  it('removes credentials, keeps claude auth, hardens git', () => {
    const e = agentEnv({
      PATH: '/bin',
      HOME: '/h',
      SSH_AUTH_SOCK: 's',
      GH_TOKEN: 'a',
      GITHUB_TOKEN: 'b',
      GITLAB_TOKEN: 'c',
      NPM_TOKEN: 'd',
      MY_SECRET: 'e',
      DB_PASSWORD: 'f',
      STRIPE_API_KEY: 'g',
      ANTHROPIC_API_KEY: 'keep',
      CLAUDE_CODE_OAUTH_TOKEN: 'keep2',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'credential.helper',
      GIT_CONFIG_VALUE_0: 'store',
    })
    for (const k of ['SSH_AUTH_SOCK', 'GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN', 'NPM_TOKEN', 'MY_SECRET', 'DB_PASSWORD', 'STRIPE_API_KEY']) assert.equal(e[k], undefined, k)
    assert.equal(e.ANTHROPIC_API_KEY, 'keep')
    assert.equal(e.CLAUDE_CODE_OAUTH_TOKEN, 'keep2')
    assert.equal(e.PATH, '/bin')
    assert.equal(e.GIT_TERMINAL_PROMPT, '0')
    assert.equal(e.GIT_ASKPASS, '/bin/false')
    assert.equal(e.SSH_ASKPASS, '/bin/false')
    assert.equal(e.GIT_SSH_COMMAND, '/bin/false')
    assert.equal(e.GIT_CONFIG_COUNT, '2')
    assert.equal(e.GIT_CONFIG_KEY_0, 'credential.helper')
    assert.equal(e.GIT_CONFIG_VALUE_0, '')
    assert.equal(e.GIT_CONFIG_KEY_1, 'core.hooksPath')
    assert.equal(e.GIT_CONFIG_VALUE_1, '/dev/null')
  })
  it('keeps every Claude credential that preview commands lose', () => {
    const base = { CLAUDE_CODE_OAUTH_TOKEN: 'a', ANTHROPIC_API_KEY: 'b', ANTHROPIC_AUTH_TOKEN: 'c' }
    const e = agentEnv(base)
    for (const [k, v] of Object.entries(base)) assert.equal(e[k], v, k)
  })
  it('does not mutate the base and applies extras', () => {
    const base = { GH_TOKEN: 'x' }
    const e = agentEnv(base, { NOOTED_PORT: '4901' })
    assert.equal(base.GH_TOKEN, 'x')
    assert.equal(e.NOOTED_PORT, '4901')
  })
})

describe('delegation and models', () => {
  const PHASES: Phase[] = ['triage', 'discussion', 'implementing', 'init']
  const inherited = {
    CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '0',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5',
    ANTHROPIC_SMALL_FAST_MODEL: 'claude-haiku-4-5',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0',
    CLAUDE_CODE_FORK_SUBAGENT: '1',
  }
  const expected = {
    CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet',
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-sonnet-5-6',
    ANTHROPIC_SMALL_FAST_MODEL: 'claude-sonnet-5-6',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_FORK_SUBAGENT: '0',
  }

  it('has the Agent tool only while implementing', () => {
    for (const phase of PHASES) {
      const t = toolPolicy(phase)
      assert.deepEqual([t.tools.includes('Agent'), t.allowed.includes('Agent')], [phase === 'implementing', phase === 'implementing'], phase)
    }
  })

  it('replaces inherited and manifest values, in the environment and in --settings, in every phase', async () => {
    for (const phase of PHASES) {
      const s = stub(OK)
      const d = createAgentDriver({ spawner, binary: s.binary, baseEnv: { PATH: process.env.PATH, ...inherited } })
      await d.runTurn(input({ phase, env: { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' } }))
      const { argv, env } = rec(s.record)
      for (const [k, v] of Object.entries(expected)) assert.equal(env[k], v, `${phase}: ${k}`)
      assert.deepEqual(JSON.parse(val(argv, '--settings')), { env: expected }, phase)
    }
  })

  it('takes the Sonnet model the environment names for the background calls', () => {
    assert.equal(modelSetup('triage', undefined, { ANTHROPIC_DEFAULT_SONNET_MODEL: 'eu.sonnet' }).env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'eu.sonnet')
  })

  it('passes the model of the phase, and never a Haiku one', () => {
    const models = { triageModel: 'sonnet', workModel: 'opus' }
    assert.deepEqual(PHASES.map((phase) => val(buildArgs(input({ phase, models })), '--model')), ['sonnet', 'sonnet', 'opus', 'sonnet'])
    for (const m of ['haiku', 'claude-haiku-4-5', 'Haiku']) assert.ok(!buildArgs(input({ models: { triageModel: m, workModel: m } })).includes('--model'), m)
  })
})

describe('runTurn with a stub claude', () => {
  it('builds the first-turn command', async () => {
    const s = stub(OK)
    const d = createAgentDriver({ spawner, binary: s.binary, baseEnv: { PATH: process.env.PATH, GH_TOKEN: 'leak', SSH_AUTH_SOCK: 'leak', ANTHROPIC_API_KEY: 'k' } })
    const r = await d.runTurn(input({ env: { NOOTED_PORT: '4900' } }))
    assert.deepEqual(r, { ok: true, text: 'hi', costUsd: 0.12, sessionId: SID, numTurns: 3 })
    const { argv, env } = rec(s.record)
    assert.equal(argv[0], '-p')
    assert.equal(argv[1], 'do it')
    assert.equal(val(argv, '--output-format'), 'stream-json')
    assert.ok(argv.includes('--verbose'))
    assert.equal(val(argv, '--session-id'), SID)
    assert.ok(!argv.includes('--resume'))
    assert.equal(val(argv, '--append-system-prompt'), 'RULES')
    assert.ok(argv.includes('--strict-mcp-config'))
    assert.deepEqual(JSON.parse(val(argv, '--mcp-config')), { mcpServers: { nooted: { type: 'http', url: 'http://127.0.0.1:1234/s/secret' } } })
    assert.equal(val(argv, '--permission-mode'), 'dontAsk')
    assert.equal(val(argv, '--model'), 'sonnet')
    assert.equal(val(argv, '--max-budget-usd'), '1.5')
    assert.ok(val(argv, '--allowedTools').includes('mcp__nooted__comment'))
    assert.ok(val(argv, '--disallowedTools').includes('Bash(git push:*)'))
    assert.equal(env.GH_TOKEN, undefined)
    assert.equal(env.SSH_AUTH_SOCK, undefined)
    assert.equal(env.ANTHROPIC_API_KEY, 'k')
    assert.equal(env.GIT_CONFIG_VALUE_0, '')
    assert.equal(env.NOOTED_PORT, '4900')
  })

  it('resumes later turns', async () => {
    const s = stub(OK)
    const d = createAgentDriver({ spawner, binary: s.binary })
    await d.runTurn(input({ resume: true, phase: 'implementing' }))
    const { argv } = rec(s.record)
    assert.equal(val(argv, '--resume'), SID)
    assert.ok(!argv.includes('--session-id'))
    assert.ok(val(argv, '--allowedTools').includes('Edit'))
  })

  it('init has an empty MCP server set', () => {
    const argv = buildArgs(input({ phase: 'init', toolUrl: undefined }))
    assert.deepEqual(JSON.parse(val(argv, '--mcp-config')), { mcpServers: {} })
    assert.ok(argv.includes('--strict-mcp-config'))
  })

  it('kills on timeout', async () => {
    const s = stub('setTimeout(() => {}, 30000)')
    const d = createAgentDriver({ spawner, binary: s.binary })
    const r = await d.runTurn(input({ timeoutMs: 400 }))
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.reason, 'timeout')
  })

  it('maps error JSON to error', async () => {
    const s = stub(`console.log(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom', session_id: 'x', total_cost_usd: 0.5 })); process.exit(1)`)
    const r = await createAgentDriver({ spawner, binary: s.binary }).runTurn(input())
    assert.deepEqual(r, { ok: false, reason: 'error', message: 'boom', costUsd: 0.5 })
  })

  it('maps budget exhaustion', async () => {
    const s = stub(`console.log(JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 2 })); process.exit(1)`)
    const r = await createAgentDriver({ spawner, binary: s.binary }).runTurn(input())
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.reason, 'budget')
  })

  it('counts a missing cost as 0 and warns', async () => {
    const s = stub(`console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'abc' }))`)
    const warns: string[] = []
    const log = { info() {}, error() {}, warn: (m: string) => void warns.push(m) }
    const r = await createAgentDriver({ spawner, log, binary: s.binary }).runTurn(input())
    assert.ok(r.ok && r.costUsd === 0 && r.sessionId === 'abc')
    assert.equal(warns.length, 1)
  })

  it('treats garbage output and a non-zero exit as errors', async () => {
    const s = stub('console.log("not json"); process.exit(2)')
    const r = await createAgentDriver({ spawner, binary: s.binary }).runTurn(input())
    assert.ok(!r.ok && r.reason === 'error')
  })

  it('takes the result from the last result line and the figures from the latest event (made-up stream)', async () => {
    const lines = [
      { type: 'system', subtype: 'init' },
      { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.1, resets_at: 1_800_000_000 } } } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'the file says {"type":"result"}' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: 'first', total_cost_usd: 0.1 },
      { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.2, resets_at: 1_800_000_000 } } } },
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } },
      { type: 'result', subtype: 'success', is_error: false, result: 'last', total_cost_usd: 0.3, session_id: SID },
    ]
    const s = stub(`process.stderr.write('warn\\n'); console.log(${JSON.stringify(lines.map((l) => JSON.stringify(l)).join('\n'))})`)
    let logged = ''
    let ended = 0
    const r = await createAgentDriver({ spawner, binary: s.binary }).runTurn(input({ logTo: { write: (c) => void (logged += c), end: () => void ended++ } }))
    assert.deepEqual(r, { ok: true, text: 'last', costUsd: 0.3, sessionId: SID, numTurns: undefined, usage: { fiveHour: { percent: 20, resetsAt: 1_800_000_000_000 } } })
    assert.match(logged, /^warn\n\{.*"result":"last"/)
    assert.ok(!logged.includes('the file says'))
    assert.equal(ended, 1)
  })

  it('reports an unspawnable binary as an error', async () => {
    const r = await createAgentDriver({ spawner, binary: '/nonexistent/claude' }).runTurn(input())
    assert.ok(!r.ok && r.reason === 'error')
  })
})

describe('real claude --help', async () => {
  let help: string | null = null
  try {
    const r = await spawner.run('claude', ['--help'], { cwd: tmpdir(), timeoutMs: 20_000 })
    if (r.code === 0) help = r.stdout
  } catch {
    // claude absent
  }
  it('lists every flag the driver can emit', { skip: help === null && 'claude not installed' }, () => {
    const argv = [
      ...buildArgs(input({ resume: false })),
      ...buildArgs(input({ resume: true })),
    ].filter((a) => a.startsWith('-'))
    for (const flag of new Set(argv)) assert.ok(help!.includes(flag), `${flag} missing from claude --help`)
    assert.ok(help!.includes('dontAsk'))
  })
})

describe('abortAll', () => {
  it('kills in-flight turns, which resolve as failed with "aborted"', async () => {
    const s = stub(`setTimeout(() => {}, 60000)`)
    const driver = createAgentDriver({ spawner, binary: s.binary })
    const turn = driver.runTurn(input({ timeoutMs: 60_000 }))
    await new Promise((r) => setTimeout(r, 300))
    driver.abortAll()
    const r = await turn
    assert.equal(r.ok, false)
    assert.equal(!r.ok && r.message, 'aborted')
  })
})

describe('a turn on OpenCode Go', () => {
  const go = { key: 'oc_sk_test', configDir: '/state/claude-go' }
  const models = { triageModel: 'deepseek-v4.1-flash', workModel: 'deepseek-v4.1-flash' }
  const claude = {
    PATH: process.env.PATH,
    ANTHROPIC_API_KEY: 'sk-ant-api',
    ANTHROPIC_AUTH_TOKEN: 'sk-ant-auth',
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5',
    CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat',
    CLAUDE_CONFIG_DIR: '/home/me/.claude',
    CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_SECRET_ACCESS_KEY: 'aws',
  }
  // Whatever a repo's manifest sets, too.
  const extra = { ANTHROPIC_BASE_URL: 'https://elsewhere.example', NOOTED_PORT: '4901' }

  it('gets the Go key, address and settings folder, and no Claude sign-in', async () => {
    const s = stub(OK)
    const driver = createAgentDriver({ spawner, binary: s.binary, baseEnv: claude })
    for (const phase of ['triage', 'implementing'] as const) {
      await driver.runTurn(input({ phase, cwd: tmpdir(), models, go, env: extra, budgetUsd: 3 }))
      const { env, argv } = rec(s.record)
      assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'oc_sk_test')
      assert.equal(env.ANTHROPIC_BASE_URL, 'https://opencode.ai/inference/go/anthropic')
      assert.equal(env.CLAUDE_CONFIG_DIR, '/state/claude-go')
      assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1')
      assert.equal(env.NOOTED_PORT, '4901')
      for (const k of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'AWS_SECRET_ACCESS_KEY']) assert.equal(env[k], undefined, k)
      // Every model anything could ask for is the Go model.
      for (const [k, v] of Object.entries(env)) if (/_MODEL$/.test(k)) assert.equal(v, 'deepseek-v4.1-flash', k)
      assert.equal(val(argv, '--model'), 'deepseek-v4.1-flash')
      assert.ok(!argv.includes('--max-budget-usd'))
      const settings = JSON.parse(val(argv, '--settings')) as { env: Record<string, string> }
      assert.deepEqual([settings.env.ANTHROPIC_BASE_URL, settings.env.ANTHROPIC_API_KEY, settings.env.CLAUDE_CODE_OAUTH_TOKEN], ['https://opencode.ai/inference/go/anthropic', '', ''])
      // The arguments are visible in the process list.
      assert.ok(!argv.join(' ').includes('oc_sk_test'))
      assert.equal(val(argv, '--disallowedTools'), toolPolicy(phase).disallowed.join(','))
    }
  })

  it('counts the cost from the tokens, not from what Claude Code says, and keeps no usage figures', async () => {
    const result = { type: 'result', subtype: 'success', is_error: false, result: 'hi', session_id: SID, total_cost_usd: 12, modelUsage: { 'deepseek-v4.1-flash': { inputTokens: 1_000_000, outputTokens: 1_000_000 } } }
    const figures = { type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'five_hour', utilization: 0.5, resetsAt: 1_900_000_000 } }
    const s = stub(`console.log(${JSON.stringify(JSON.stringify(figures))}); console.log(${JSON.stringify(JSON.stringify(result))})`)
    const driver = createAgentDriver({ spawner, binary: s.binary, now: () => Date.UTC(2026, 11, 30, 12) })
    const turn = await driver.runTurn(input({ cwd: tmpdir(), models, go }))
    assert.equal(turn.costUsd.toFixed(2), '0.75')
    assert.equal(turn.usage, undefined)
  })
})
