import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { NeedsLoginError } from './auth.ts'
import { createRepoLock } from './clones.ts'
import { createDeploymentChecker, type DeploymentCheckerDeps } from './deployments.ts'
import type { DeploymentEntry, DeploymentReport } from './nooted-client.ts'
import type { ResolvedProject } from './projects.ts'
import type { DeploySettings } from './repo-config.ts'
import { createSpawner } from './spawn.ts'

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim()

const DEV = 'https://dev.example/version'
const PROD = 'https://example/version'
const SECRET = 'do-not-log-this'

let root: string
let remote: string
let repo: string
/** An older commit, the merge, and one after it. */
let older: string
let merge: string
let later: string

const commit = (cwd: string, name: string) => {
  writeFileSync(join(cwd, name), name)
  g(cwd, 'add', '-A')
  g(cwd, 'commit', '-qm', name)
  return g(cwd, 'rev-parse', 'HEAD')
}
const clone = (name: string) => {
  const dir = join(root, name)
  execFileSync('git', ['clone', '-q', remote, dir], { env: gitEnv, stdio: 'ignore' })
  return dir
}
/** A commit on the remote that `repo` has not fetched yet. */
const pushElsewhere = (name: string) => {
  const other = clone(`other-${name}`)
  const sha = commit(other, name)
  g(other, 'push', '-q', 'origin', 'main')
  return sha
}

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-deploy-')))
  remote = join(root, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: gitEnv })
  repo = clone('repo')
  older = commit(repo, 'older')
  merge = commit(repo, 'merge')
  later = commit(repo, 'later')
  g(repo, 'push', '-q', 'origin', 'main')
})
after(() => rmSync(root, { recursive: true, force: true }))

const project = (deploy: DeploySettings | undefined, o: Partial<ResolvedProject> = {}): ResolvedProject => ({
  origin: 'https://nooted.test',
  projectId: 'p1',
  repo,
  costLimitUsd: 10,
  protectedPaths: [],
  remote: 'origin',
  ...(deploy ? { deploy } : {}),
  ...o,
})
const BOTH: DeploySettings = { release: 'github_release', dev: DEV, production: PROD }
const entry = (o: Partial<DeploymentEntry> = {}): DeploymentEntry => ({ itemId: 'r1', mergeCommit: merge, release: null, devLive: false, productionLive: false, ...o })

const answer = (body: unknown, status = 200) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
const runs = (sha: string) => answer({ commit: sha, other: 'ignored' })

function harness(o: { deps?: Partial<DeploymentCheckerDeps> } = {}) {
  let t = 1_000_000
  const waiting: DeploymentEntry[] = [entry()]
  const listed: string[] = []
  const reports: ({ itemId: string } & DeploymentReport)[] = []
  const reads: string[] = []
  const urls = new Map<string, () => Response | Promise<Response>>()
  const logs: string[] = []
  const gitCalls: string[][] = []
  const spawner = createSpawner()
  const ctl = { listFail: null as Error | null, reportFail: null as Error | null }
  const checker = createDeploymentChecker({
    nootedFor: () => ({
      listDeployments: async (projectId) => {
        if (ctl.listFail) throw ctl.listFail
        listed.push(projectId)
        return structuredClone(waiting)
      },
      setDeployment: async (itemId, report) => {
        if (ctl.reportFail) throw ctl.reportFail
        reports.push({ itemId, ...report })
        Object.assign(waiting.find((w) => w.itemId === itemId)!, report)
      },
    }),
    spawner: { ...spawner, run: (cmd, args, opts) => (gitCalls.push(args), spawner.run(cmd, args, { ...opts, env: { ...opts.env, ...gitEnv } })) },
    lock: createRepoLock(),
    logger: { info: (m) => void logs.push(`INFO ${m}`), warn: (m) => void logs.push(`WARN ${m}`) },
    now: () => t,
    fetch: (async (url: string) => {
      reads.push(url)
      const respond = urls.get(url)
      if (!respond) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      return respond()
    }) as unknown as typeof fetch,
    ...o.deps,
  })
  return {
    checker,
    waiting,
    listed,
    reports,
    reads,
    urls,
    logs,
    ctl,
    fetches: () => gitCalls.filter((a) => a[0] === 'fetch').length,
    warnings: () => logs.filter((l) => l.startsWith('WARN')),
    advance: (ms: number) => void (t += ms),
    /** A round, a minute after the last one. */
    async round(projects = [project(BOTH)]) {
      t += 60_000
      await checker.tick(projects)
    },
  }
}

describe('inclusion by ancestry', () => {
  it('counts the merge itself and later commits, and notices a rollback', async () => {
    const h = harness()
    h.urls.set(DEV, runs(merge))
    h.urls.set(PROD, runs(older))
    await h.round()
    assert.deepEqual(h.reports, [{ itemId: 'r1', release: 'github_release', devLive: true }])
    h.urls.set(PROD, runs(later))
    await h.round()
    assert.deepEqual(h.reports[1], { itemId: 'r1', release: 'github_release', productionLive: true })
    h.urls.set(PROD, runs(older))
    await h.round()
    assert.deepEqual(h.reports[2], { itemId: 'r1', release: 'github_release', productionLive: false })
    await h.round()
    assert.equal(h.reports.length, 3, 'nothing differs')
    assert.equal(h.fetches(), 0)
  })

  it('fetches a commit it lacks, and tells in the next round', async () => {
    const h = harness()
    const local = g(repo, 'rev-parse', 'main')
    const fresh = pushElsewhere('fresh')
    h.urls.set(PROD, runs(fresh))
    await h.round([project({ release: 'push_to_main', production: PROD })])
    assert.deepEqual(h.reports, [{ itemId: 'r1', release: 'push_to_main' }])
    assert.equal(h.fetches(), 1)
    assert.deepEqual(h.warnings(), [])
    await h.round([project({ release: 'push_to_main', production: PROD })])
    assert.deepEqual(h.reports[1], { itemId: 'r1', release: 'push_to_main', productionLive: true })
    assert.equal(g(repo, 'rev-parse', 'main'), local, 'no local branch moved')
  })

  it('reports nothing about an environment running a commit that is not on the remote, fetching at most every 5 minutes', async () => {
    const h = harness()
    h.waiting[0] = entry({ release: 'github_release', devLive: true })
    h.urls.set(DEV, runs('0'.repeat(40)))
    h.urls.set(PROD, runs(older))
    for (let i = 0; i < 5; i++) await h.round()
    assert.deepEqual(h.reports, [])
    assert.equal(h.fetches(), 1)
    assert.equal(h.warnings().length, 1)
    assert.match(h.warnings()[0]!, /cannot tell what dev includes/)
    assert.ok(!h.warnings()[0]!.includes('0'.repeat(40)))
    await h.round()
    assert.equal(h.fetches(), 2)
    await h.round()
    assert.equal(h.warnings().length, 1)
  })

  it('hands git nothing but full hashes', async () => {
    const h = harness()
    h.waiting[0] = entry({ mergeCommit: '--all', release: 'github_release' })
    h.urls.set(DEV, runs(later))
    h.urls.set(PROD, runs(later))
    await h.round()
    assert.deepEqual(h.reports, [])
  })
})

describe('version URL answer', () => {
  const rejected: [string, () => Response, RegExp][] = [
    ['a short hash', answer({ commit: '8a78078' }), /full commit hash/],
    ['a tag', answer({ commit: 'v1.0.0' }), /full commit hash/],
    ['no commit', answer({ release: SECRET }), /full commit hash/],
    ['null', answer('null'), /full commit hash/],
    ['text', answer(SECRET), /did not answer with JSON/],
    ['an error', answer(SECRET, 500), /answered 500/],
    ['more than 4 KiB', answer({ commit: 'a'.repeat(40), pad: 'x'.repeat(5000) }), /more than 4 KiB/],
  ]
  for (const [name, respond, reason] of rejected) {
    it(`rejects ${name} without logging the body`, async () => {
      const h = harness()
      h.waiting[0] = entry({ release: 'push_to_main' })
      h.urls.set(PROD, respond)
      await h.round([project({ release: 'push_to_main', production: PROD })])
      assert.deepEqual(h.reports, [])
      assert.equal(h.warnings().length, 1)
      assert.match(h.warnings()[0]!, reason)
      assert.ok(!h.logs.join('\n').includes(SECRET))
    })
  }

  it('logs a 404 as information', async () => {
    const h = harness()
    h.urls.set(DEV, runs(later))
    h.urls.set(PROD, answer('', 404))
    await h.round()
    assert.deepEqual(h.warnings(), [])
    assert.equal(h.logs.filter((l) => /^INFO .*production version URL .* answered 404/.test(l)).length, 1)
  })

  it('does not follow a redirect, sends no credentials and gives up on a silent server', async () => {
    const seen: { url: string; auth: string | undefined; cookie: string | undefined }[] = []
    const server = createServer((req, res) => {
      seen.push({ url: req.url!, auth: req.headers.authorization, cookie: req.headers.cookie })
      if (req.url === '/moved') return void res.writeHead(302, { location: '/version' }).end()
      if (req.url === '/silent') return
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ commit: later }))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      const h = harness({ deps: { fetch, timeoutMs: 200 } })
      await h.round([project({ release: 'github_release', dev: `${base}/moved`, production: `${base}/silent` })])
      assert.deepEqual(h.reports, [{ itemId: 'r1', release: 'github_release' }])
      assert.deepEqual(seen.map((s) => s.url).sort(), ['/moved', '/silent'])
      assert.match(h.warnings().join('\n'), /moved answered 302[\s\S]*silent did not answer within/)
      await h.round([project({ release: 'github_release', dev: `${base}/version?x=1` })])
      assert.deepEqual(h.reports[1], { itemId: 'r1', release: 'github_release', devLive: true })
      assert.equal(seen.at(-1)!.url, '/version?x=1')
      assert.ok(seen.every((s) => !s.auth && !s.cookie))
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})

describe('failed checks', () => {
  it('keeps what was reported, and says each problem once until it changes or ends', async () => {
    const h = harness()
    h.waiting[0] = entry({ release: 'push_to_main', productionLive: true })
    const only = [project({ release: 'push_to_main', production: PROD })]
    for (let i = 0; i < 60; i++) await h.round(only)
    assert.deepEqual(h.reports, [])
    assert.equal(h.warnings().length, 1)
    assert.match(h.warnings()[0]!, /could not be reached \(ECONNREFUSED\)/)
    h.urls.set(PROD, answer('', 503))
    await h.round(only)
    await h.round(only)
    assert.equal(h.warnings().length, 2)
    h.urls.set(PROD, runs(later))
    await h.round(only)
    h.urls.delete(PROD)
    await h.round(only)
    assert.equal(h.warnings().length, 3)
  })

  it('says once that Nooted did not answer or take a report, and nothing about a missing sign-in', async () => {
    const h = harness()
    h.urls.set(DEV, runs(later))
    h.urls.set(PROD, runs(older))
    h.ctl.listFail = new NeedsLoginError('refresh failed')
    await h.round()
    assert.deepEqual(h.logs, [])
    h.ctl.listFail = new Error('boom')
    await h.round()
    await h.round()
    h.ctl.listFail = null
    h.ctl.reportFail = new Error('The request is not Done.')
    await h.round()
    await h.round()
    assert.equal(h.warnings().length, 2)
  })
})

describe('checking', () => {
  it('reads no version URL when nothing waits, and leaves a project without deploy alone', async () => {
    const h = harness()
    h.waiting.length = 0
    await h.round([project(BOTH), project(undefined, { projectId: 'p2' })])
    assert.deepEqual(h.listed, ['p1'])
    assert.deepEqual(h.reads, [])
  })

  it('reads each URL once a round, however many requests and projects wait', async () => {
    const h = harness()
    h.waiting.push(entry({ itemId: 'r2', mergeCommit: older }))
    h.urls.set(DEV, runs(later))
    h.urls.set(PROD, runs(older))
    await h.round([project(BOTH), project(BOTH, { projectId: 'p2' })])
    assert.deepEqual(h.reads.sort(), [DEV, PROD].sort())
    assert.deepEqual(h.reports.slice(0, 2), [
      { itemId: 'r1', release: 'github_release', devLive: true },
      { itemId: 'r2', release: 'github_release', devLive: true, productionLive: true },
    ])
  })

  it('starts a round at once and then once a minute, never two at a time', async () => {
    const h = harness()
    let answerNow = () => {}
    h.urls.set(PROD, () => new Promise<Response>((r) => void (answerNow = () => r(runs(later)()))))
    const only = [project({ release: 'push_to_main', production: PROD })]
    const first = h.checker.tick(only)
    while (!h.reads.length) await new Promise((r) => setTimeout(r, 5))
    h.advance(120_000)
    await h.checker.tick(only)
    assert.equal(h.listed.length, 1)
    answerNow()
    await first
    assert.equal(h.reports.length, 1, 'a change made while the runner was off shows in the first round')
    h.urls.set(PROD, runs(later))
    await h.checker.tick(only)
    assert.equal(h.listed.length, 2)
    h.advance(59_000)
    await h.checker.tick(only)
    assert.equal(h.listed.length, 2)
    h.advance(1000)
    await h.checker.tick(only)
    assert.equal(h.listed.length, 3)
  })

  it('stops for good on shutdown', async () => {
    const h = harness()
    h.checker.stop()
    await h.round()
    assert.deepEqual(h.listed, [])
  })
})
