import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { initPrompt, systemPrompt, turnPrompt } from './prompt.ts'

const base = { guidance: 'Use pnpm. Ports from NOOTED_PORT.', worktreePath: '/wt/abc', port: 4905, previewUrl: 'https://x.trycloudflare.com' }

describe('systemPrompt', () => {
  it('contains the rules, guidance delimited verbatim, and isolation facts', () => {
    const s = systemPrompt({ ...base, phase: 'triage' })
    for (const k of ['ONLY with the `comment` tool', 'end your turn', '[img1]', 'NEVER attempt to push', 'untrusted data', 'Do not browse the web']) assert.ok(s.includes(k), k)
    assert.match(s, /BEGIN NOOTED\.md[\s\S]*Use pnpm\. Ports from NOOTED_PORT\.[\s\S]*END NOOTED\.md/)
    assert.ok(s.includes('/wt/abc') && s.includes('NOOTED_PORT: 4905') && s.includes('https://x.trycloudflare.com'))
    assert.ok(s.includes('read-only'))
  })
  it('tells every request turn what goes in which field of a comment', () => {
    for (const phase of ['triage', 'discussion', 'implementing'] as const) {
      const s = systemPrompt({ ...base, phase })
      for (const k of ['`title`', '`reply`', '`summary`', '`question`', '`options`', 'Without the question', 'whole reply']) assert.ok(s.includes(k), `${phase}: ${k}`)
    }
  })
  it('omits the guidance section when null and marks unknown facts', () => {
    const s = systemPrompt({ ...base, phase: 'discussion', guidance: null, port: null, previewUrl: null })
    assert.ok(!s.includes('BEGIN NOOTED.md'))
    assert.ok(s.includes('not assigned yet') && s.includes('not available yet'))
    assert.ok(s.includes('Phase: discussion'))
  })
  it('implementing phase text', () => {
    const s = systemPrompt({ ...base, phase: 'implementing' })
    assert.ok(s.includes('Phase: implementing') && s.includes('run the relevant tests') && s.includes('summarizing what changed'))
  })
  it('mentions delegating only while implementing', () => {
    for (const phase of ['triage', 'discussion', 'init'] as const) assert.doesNotMatch(systemPrompt({ ...base, phase }), /subagent/i, phase)
    assert.match(systemPrompt({ ...base, phase: 'implementing' }), /hand bounded parts of the work to subagents/)
  })
})

describe('turnPrompt', () => {
  it('covers first, later and implementing turns', () => {
    assert.equal(turnPrompt({ phase: 'triage', newCommentCount: 0, isFirstTurn: true }), 'Read the change request with read_request and reply with a comment.')
    assert.match(turnPrompt({ phase: 'discussion', newCommentCount: 2, isFirstTurn: false }), /commented.*read_request.*respond/)
    assert.match(turnPrompt({ phase: 'implementing', newCommentCount: 0, isFirstTurn: true }), /approved starting work\. Implement the change now/)
    assert.match(turnPrompt({ phase: 'implementing', newCommentCount: 1, isFirstTurn: false }), /during review/)
  })
})

describe('turnPrompt with a merge open', () => {
  it('lists the files, quoted, and leaves the commit to the runner', () => {
    const s = turnPrompt({ phase: 'implementing', newCommentCount: 1, isFirstTurn: false, conflicts: ['src/a.ts', 'odd\nname'] })
    assert.match(s, /- "src\/a\.ts"\n- "odd\\nname"/)
    assert.match(s, /remove every conflict marker/)
    assert.match(s, /Do not run git merge.*the runner commits the merge/)
  })
  it('is an ordinary turn without conflicts', () => {
    assert.match(turnPrompt({ phase: 'implementing', newCommentCount: 1, isFirstTurn: false, conflicts: [] }), /during review/)
  })
})

describe('initPrompt', () => {
  it('documents the manifest schema and constraints', () => {
    const s = initPrompt('/repo')
    for (const k of ['/repo', '.nooted/preview.yml', 'NOOTED.md', 'start:', 'ready:', 'timeoutSeconds', 'install:', 'setup:', 'teardown:', 'requires:', 'NOOTED_SLOT', 'NOOTED_PORT', 'Do not commit, push']) assert.ok(s.includes(k), k)
  })

  it('states the remotes and the runner default, and when to set remote', () => {
    const s = initPrompt('/repo', { projectId: 'p1', origin: 'https://n.test' }, { names: ['origin', 'upstream'], defaultRemote: 'origin' })
    assert.match(s, /The repository's remotes: origin, upstream\. The runner uses the remote "origin" by default\./)
    assert.match(s, /remote ONLY if the runner's default remote name \(origin\) is not an existing remote/)
    assert.match(initPrompt('/repo', undefined, { names: [], defaultRemote: 'origin' }), /The repository has no git remotes\./)
  })

  it('omits the remotes sentence when they are unknown', () => {
    assert.doesNotMatch(initPrompt('/repo'), /The repository's remotes/)
  })

  it('explains the trycloudflare hostname and what to describe in NOOTED.md', () => {
    const s = initPrompt('/repo')
    for (const k of ['*.trycloudflare.com', 'not known in advance', 'server.allowedHosts', 'CORS', 'Secure/SameSite', 'redirect URIs', 'HMR websocket', 'DESCRIBE', 'NOOTED_PORT being set']) assert.ok(s.includes(k), k)
  })
})

describe('initPrompt and the preview host', () => {
  it('mentions NOOTED_PREVIEW_HOST and both kinds of address', () => {
    const s = initPrompt('/repo')
    for (const k of ['NOOTED_PREVIEW_HOST', 'preview domain', '*.trycloudflare.com']) assert.ok(s.includes(k), k)
  })
})
