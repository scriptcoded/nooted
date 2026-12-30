import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { NeedsLoginError, createFileAuthProvider, login } from './auth.ts'
import { startFakeNooted } from './fake-nooted.ts'
import type { FakeNooted } from './fake-nooted.ts'
import { NootedToolError, createNootedClient } from './nooted-client.ts'
import type { NootedClient } from './nooted-client.ts'

let dir: string
let fake: FakeNooted
let authFile: string
let client: NootedClient
const open = async (url: string) => {
  await fetch(url)
  return true
}
const makeClient = () =>
  createNootedClient({ url: fake.origin, provider: createFileAuthProvider({ authFile, redirectUrl: 'http://127.0.0.1/callback' }) })

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'runner-client-'))
  authFile = join(dir, 'auth.json')
  fake = await startFakeNooted()
  fake.changes = Array.from({ length: 5 }, (_, i) => ({
    id: `i${i}`,
    status: i === 2 ? 'in_progress' : 'new',
    updatedAt: 1000 + i * 10,
    approved: i === 3,
    latestComment: i === 1 ? { authorKind: 'user' as const, createdAt: 1015 } : null,
    previewUrl: i === 3 ? 'https://p.example' : null,
  }))
  await login({ url: fake.mcpUrl, authFile, log: () => {}, openBrowser: open })
  client = makeClient()
})
afterEach(async () => {
  await client.close()
  await fake.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('nooted client', () => {
  it('lists projects', async () => {
    assert.deepEqual(await client.listProjects(), [
      { name: 'Site', id: 'p1' },
      { name: 'Docs', id: 'p2' },
    ])
  })

  it('lists one page of changes with mapped fields and a cursor', async () => {
    const page = await client.listChanges('p1', { since: 0, limit: 2 })
    assert.equal(page.entries.length, 2)
    assert.deepEqual(page.entries[1], {
      id: 'i1',
      status: 'new',
      updatedAt: 1010,
      approved: false,
      latestCommentAuthorKind: 'user',
      latestCommentAt: 1015,
      previewUrl: null,
    })
    assert.equal(page.entries[0]!.latestCommentAuthorKind, null)
    assert.ok(page.nextCursor)
    const next = await client.listChanges('p1', { since: 0, limit: 2, after: page.nextCursor! })
    assert.equal(next.entries[0]!.id, 'i2')
  })

  it('takes what list_changes says about the agent, from a server that says it', async () => {
    assert.equal((await client.listChanges('p1', { since: 0 })).agent, undefined)
    fake.agent = { paused: true, triageModel: 'opus', workModel: 'sonnet' }
    assert.deepEqual((await client.listChanges('p1', { since: 0 })).agent, fake.agent)
    assert.deepEqual((await client.listChangesAll('p1', { since: 0, limit: 2 })).agent, fake.agent)
    // A model the runner doesn't know is never passed on.
    fake.agent = { paused: false, triageModel: 'haiku', workModel: 'fable' }
    assert.deepEqual((await client.listChanges('p1', { since: 0 })).agent, { paused: false, triageModel: 'sonnet', workModel: 'opus' })
    // A server that names a provider also says the Go models and which requests continue with Claude.
    const choice = { paused: false, triageModel: 'sonnet', workModel: 'opus', provider: 'opencode_go', goTriageModel: 'deepseek-v4.1-flash', goWorkModel: 'deepseek-v4.1-flash', claudeItems: ['i1'] }
    fake.agent = choice
    assert.deepEqual((await client.listChanges('p1', { since: 0 })).agent, choice)
    fake.agent = { ...choice, provider: 'other', goWorkModel: 'kimi-k3' }
    assert.deepEqual((await client.listChanges('p1', { since: 0 })).agent, { ...choice, provider: 'claude' })
    fake.agent = null
  })

  it('pages through everything, or stops when asked and returns the resume cursor', async () => {
    const all = await client.listChangesAll('p1', { since: 0, limit: 2 })
    assert.deepEqual(all.entries.map((e) => e.id), ['i0', 'i1', 'i2', 'i3', 'i4'])
    assert.equal(all.nextCursor, null)

    const part = await client.listChangesAll('p1', { since: 0, limit: 2, shouldStop: (es) => es.length >= 2 })
    assert.equal(part.entries.length, 2)
    assert.ok(part.nextCursor)
    const rest = await client.listChangesAll('p1', { since: 0, limit: 2, after: part.nextCursor! })
    assert.deepEqual(rest.entries.map((e) => e.id), ['i2', 'i3', 'i4'])
  })

  it('getRequest passes content blocks through and exposes the digest', async () => {
    const r = await client.getRequest('i1')
    assert.equal(r.digest, '# Digest of i1')
    assert.deepEqual(r.content.map((b) => b.type), ['text', 'image'])
    assert.equal(r.content[1]!.type === 'image' && r.content[1]!.mimeType, 'image/png')
  })

  it('sends a comment’s reply fields, and leaves out what is not given', async () => {
    await client.addComment('i1', 'Which?', undefined, { question: 'Which?', options: [{ label: 'A' }, { label: 'B' }], agent: 'Claude Code', model: undefined })
    await client.addComment('i1', 'hello', [], {})
    assert.deepEqual(
      fake.calls.filter((c) => c.tool === 'add_comment').map((c) => c.args),
      [{ itemId: 'i1', body: 'Which?', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }], agent: 'Claude Code' }, { itemId: 'i1', body: 'hello' }],
    )
  })

  it('comments, uploads, sets preview and status', async () => {
    assert.deepEqual(await client.addComment('i1', 'hello', ['att1']), { commentId: 'c1' })
    assert.equal(await client.uploadAttachment('i1', new Uint8Array([1, 2, 3])), 'att1')
    await client.setPreviewUrl('i1', 'https://x.example')
    await client.setPreviewUrl('i1', 'https://x.example', 'ready')
    await client.setPreviewUrl('i1', '')
    await client.setStatus('i1', 'in_progress')
    const byTool = Object.fromEntries(fake.calls.map((c) => [c.tool, c.args]))
    assert.deepEqual(byTool.add_comment, { itemId: 'i1', body: 'hello', attachmentIds: ['att1'] })
    assert.equal(byTool.upload_attachment!.data, Buffer.from([1, 2, 3]).toString('base64'))
    assert.deepEqual(byTool.set_feedback_status, { itemId: 'i1', status: 'in_progress' })
    assert.equal(fake.calls.filter((c) => c.tool === 'set_preview_url').length, 3)
    assert.deepEqual(
      fake.calls.filter((c) => c.tool === 'set_preview_url').map((c) => c.args.status),
      [undefined, 'ready', undefined],
    )
  })

  it('getStatus reads status and approved from list_changes, scanning only from the last seen time', async () => {
    const s = await client.getStatus('i3', { projectId: 'p1', sinceUpdatedAt: 1030 })
    assert.deepEqual(s, { id: 'i3', status: 'new', approved: true, updatedAt: 1030, previewUrl: 'https://p.example' })
    assert.equal(fake.calls.filter((c) => c.tool === 'list_changes').at(-1)!.args.since, 1029)
    assert.equal((await client.getStatus('i2', { projectId: 'p1' })).status, 'in_progress')
    await assert.rejects(client.getStatus('nope', { projectId: 'p1' }), NootedToolError)
  })

  it('maps tool errors to NootedToolError', async () => {
    await assert.rejects(client.getRequest('missing'), (e) => e instanceof NootedToolError && e.message === 'Not found.' && e.tool === 'get_feedback')
    await assert.rejects(client.setPreviewUrl('i1', 'http://insecure'), /https/)
  })

  it('reports activity, heartbeats keep since, and clear removes it', async () => {
    await client.setAgentActivity('i1', 'implementing', 'Making the change')
    const since = fake.activityRows.get('i1')!.since
    await new Promise((r) => setTimeout(r, 5))
    await client.setAgentActivity('i1', 'implementing', 'Making the change')
    const row = fake.activityRows.get('i1')!
    assert.equal(row.since, since)
    assert.ok(row.heartbeatAt > since)
    await client.setAgentActivity('i1', 'waiting', 'Waiting for your reply')
    assert.ok(fake.activityRows.get('i1')!.since >= row.heartbeatAt)
    await client.setAgentActivity('i1', 'clear')
    assert.equal(fake.activityRows.has('i1'), false)
    assert.deepEqual(fake.activity.get('i1')!.map((r) => [r.state, r.detail]), [
      ['implementing', 'Making the change'],
      ['implementing', 'Making the change'],
      ['waiting', 'Waiting for your reply'],
      ['clear', null],
    ])
    assert.deepEqual(fake.calls.at(-1)!.args, { itemId: 'i1', state: 'clear' })
  })

  it('sends a hold with the state held, and syncs usage', async () => {
    await client.setAgentActivity('i1', 'held', 'Waiting for a usage limit', { reason: 'weekly', until: 5000 })
    assert.deepEqual(fake.calls.at(-1)!.args, { itemId: 'i1', state: 'held', detail: 'Waiting for a usage limit', reason: 'weekly', until: 5000 })

    fake.usageSync = { settings: { fiveHourMark: 70, aheadOfPace: 5 }, runAnyway: ['i1'] }
    const usage = { readAt: 1, fiveHour: { percent: 10, resetsAt: 2 }, weekly: null }
    assert.deepEqual(await client.syncUsage('p1', usage), fake.usageSync)
    assert.deepEqual(fake.calls.at(-1)!.args, { projectId: 'p1', usage })
    await client.syncUsage('p1')
    assert.deepEqual(fake.calls.at(-1)!.args, { projectId: 'p1' })
    await client.syncUsage('p1', 'unknown')
    assert.equal(fake.storedUsage, 'unknown')
  })

  it('maps a set_agent_activity error to NootedToolError', async () => {
    fake.failActivity = 'Missing scope'
    await assert.rejects(client.setAgentActivity('i1', 'thinking', 'x'), (e) => e instanceof NootedToolError && e.tool === 'set_agent_activity' && e.message === 'Missing scope')
  })

  it('refreshes ahead of expiry', async () => {
    await client.close()
    fake.expiresIn = 1
    await login({ url: fake.mcpUrl, authFile, log: () => {}, openBrowser: open })
    client = makeClient()
    fake.expiresIn = 3600
    await client.listProjects()
    assert.equal(fake.tokenRequests.at(-1)!.get('grant_type'), 'refresh_token')
  })

  it('refreshes on a 401 and carries on', async () => {
    await client.listProjects()
    fake.revokeAccessTokens()
    await client.close()
    client = makeClient()
    assert.equal((await client.listProjects()).length, 2)
    assert.equal(fake.tokenRequests.at(-1)!.get('grant_type'), 'refresh_token')
  })

  it('turns a failed refresh into NeedsLoginError', async () => {
    await client.listProjects()
    fake.revokeAccessTokens()
    fake.failRefresh = true
    await client.close()
    client = makeClient()
    await assert.rejects(client.listProjects(), (e) => e instanceof NeedsLoginError)
    // and again: no stored credentials left
    await assert.rejects(client.listProjects(), (e) => e instanceof NeedsLoginError)
  })

  it('needs login when never signed in', async () => {
    const c = createNootedClient({
      url: fake.origin,
      provider: createFileAuthProvider({ authFile: join(dir, 'none.json'), redirectUrl: 'http://127.0.0.1/callback' }),
    })
    await assert.rejects(c.listProjects(), NeedsLoginError)
  })
})

describe('nooted client: deployments', () => {
  it('records a merge, lists what waits and reports, over the tools', async () => {
    const world = fake.useWorld()
    world.addItem('r1', { status: 'done' })
    const commit = 'a'.repeat(40)
    await client.recordMerge('r1', commit)
    assert.deepEqual(await client.listDeployments('p1'), [{ itemId: 'r1', mergeCommit: commit, release: null, devLive: false, productionLive: false }])
    await client.setDeployment('r1', { release: 'github_release', devLive: true })
    assert.deepEqual(await client.listDeployments('p1'), [{ itemId: 'r1', mergeCommit: commit, release: 'github_release', devLive: true, productionLive: false }])
    assert.deepEqual(fake.calls.filter((c) => c.tool === 'set_deployment')[0]!.args, { itemId: 'r1', release: 'github_release', devLive: true })
    await assert.rejects(client.recordMerge('nope', commit), (e: Error) => e instanceof NootedToolError && e.message === 'Not found.')
    await assert.rejects(client.setDeployment('r1x', { release: 'push_to_main' }), NootedToolError)
  })
})
