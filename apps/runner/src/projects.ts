import { trustedOrigins, type Config, type ProjectConfig } from './config.ts'
import { listRemotes } from './git.ts'
import type { LogSink } from './log.ts'
import { sameOrigin } from './origin.ts'
import { loadRepoSettings, RepoConfigError, type RepoSettings } from './repo-config.ts'
import type { Spawner } from './spawn.ts'

/** A project the runner may work on, after merging the global entry and the repo's settings under the trust rules. */
export type ResolvedProject = {
  /** Canonical Nooted origin (always one of the trusted origins). */
  origin: string
  /** Nooted project id. */
  projectId: string
  name?: string
  /** Absolute path of the main checkout. */
  repo: string
  model?: string
  /** EFFECTIVE limit: min(value ?? default, maxCostLimitUsd). */
  costLimitUsd: number
  /** EXTRA protected paths only; release combines them with BUILTIN_PROTECTED, which can never be removed. */
  protectedPaths: string[]
  remote: string
}

export type ProjectSkip = { repo: string; reason: string }
export type ResolveResult = { ok: true; project: ResolvedProject } | { ok: false; skip: ProjectSkip }

export const DEFAULT_COST_LIMIT_USD = 10

/**
 * Pure merge. Precedence: the repo file overrides the global entry per key it sets, then the trust rules apply
 * to the merged result: origin must be trusted, remote must exist, cost is clamped to the ceiling, and
 * protectedPaths is the union of extras (built-ins are never in here, so they cannot be removed).
 * `legacyOrigin` is the old-style global `url`, used as the origin of a `projects[]` entry.
 */
export function resolveProject(input: {
  repo: string
  globalEntry?: ProjectConfig
  repoSettings: RepoSettings | null
  trustedOrigins: string[]
  legacyOrigin?: string
  maxCostLimitUsd: number
  defaultCostLimitUsd?: number
  remotes: string[]
}): ResolveResult {
  const { repo, globalEntry, repoSettings, maxCostLimitUsd, remotes } = input
  const skip = (reason: string): ResolveResult => ({ ok: false, skip: { repo, reason } })
  const projectId = repoSettings?.project ?? globalEntry?.id
  const origin = repoSettings?.url ?? (globalEntry ? input.legacyOrigin : undefined)
  if (!projectId || !origin) return skip(`nothing configured for ${repo}: add .nooted/runner.yml or a projects entry`)
  const trusted = input.trustedOrigins.find((t) => sameOrigin(t, origin))
  if (!trusted) {
    return skip(
      `repo ${repo} uses ${origin}, which is not in \`origins\`; add it to the runner config to trust it (logging in does not trust an origin)`,
    )
  }
  const remote = repoSettings?.remote ?? globalEntry?.remote ?? 'origin'
  if (!remotes.includes(remote)) return skip(`repo ${repo}: remote "${remote}" does not exist (remotes: ${remotes.join(', ') || 'none'})`)
  const wanted = repoSettings?.costLimitUsd ?? globalEntry?.costLimitUsd ?? input.defaultCostLimitUsd ?? DEFAULT_COST_LIMIT_USD
  const model = repoSettings?.model ?? globalEntry?.model
  return {
    ok: true,
    project: {
      origin: trusted,
      projectId,
      ...(globalEntry?.name ? { name: globalEntry.name } : {}),
      repo,
      ...(model ? { model } : {}),
      costLimitUsd: Math.min(wanted, maxCostLimitUsd),
      protectedPaths: [...new Set([...(globalEntry?.protectedPaths ?? []), ...(repoSettings?.protectedPaths ?? [])])],
      remote,
    },
  }
}

export type ProjectRegistry = ReturnType<typeof createProjectRegistry>

/**
 * Resolves every watched repo (`config.repos` plus `projects[].repo`, deduped). Settings are read with
 * loadRepoSettings, which never fetches: the caller fetches when it prepares a repo. A bad file or a git
 * failure skips only that repo. The cache holds the latest resolution per repo (a repo that now fails is
 * dropped from it, so its project stops). Each distinct skip reason is logged once.
 */
export function createProjectRegistry(deps: {
  config: Pick<Config, 'url' | 'origins' | 'repos' | 'projects' | 'maxCostLimitUsd'>
  spawner: Spawner
  log?: LogSink
}) {
  const { config, spawner } = deps
  const trusted = trustedOrigins(config)
  const legacyOrigin = config.url
  const logged = new Set<string>()
  let cache = new Map<string, ResolvedProject[]>()

  const repoList = () => [...new Set([...config.repos, ...config.projects.map((p) => p.repo)])]

  async function resolveRepo(repo: string): Promise<ResolveResult[]> {
    const entries = config.projects.filter((p) => p.repo === repo)
    const fail = (reason: string): ResolveResult[] => [{ ok: false, skip: { repo, reason } }]
    try {
      const remotes = await listRemotes(spawner, repo)
      const read = (remote: string) => loadRepoSettings({ spawner, repo, remote })
      const firstRemote = entries[0]?.remote ?? 'origin'
      let settings = await read(firstRemote)
      if (settings?.remote && settings.remote !== firstRemote && remotes.includes(settings.remote)) settings = await read(settings.remote)
      const common = { repo, repoSettings: settings, trustedOrigins: trusted, ...(legacyOrigin ? { legacyOrigin } : {}), maxCostLimitUsd: config.maxCostLimitUsd, remotes }
      if (entries.length === 0) return [resolveProject(common)]
      // The repo file overrides the matching entry (same project id, else the only entry) and stands for it.
      if (settings) {
        const entry = entries.find((e) => e.id === settings.project) ?? (entries.length === 1 ? entries[0] : undefined)
        const rest = entries.filter((e) => e !== entry)
        return [resolveProject({ ...common, ...(entry ? { globalEntry: entry } : {}) }), ...rest.map((e) => resolveProject({ ...common, globalEntry: e, repoSettings: null }))]
      }
      return entries.map((e) => resolveProject({ ...common, globalEntry: e }))
    } catch (err) {
      if (err instanceof RepoConfigError) return fail(`repo ${repo}: ${err.message}`)
      return fail(`repo ${repo}: ${(err as Error).message}`)
    }
  }

  function note(results: ResolveResult[]) {
    for (const r of results) {
      if (r.ok) continue
      const key = `${r.skip.repo}\0${r.skip.reason}`
      if (logged.has(key)) continue
      logged.add(key)
      deps.log?.write(`skipping ${r.skip.reason}\n`)
    }
  }

  return {
    trustedOrigins: trusted,

    /** Resolves all repos (re-reading each) and replaces the cache. */
    async resolveAll(): Promise<{ projects: ResolvedProject[]; skipped: ProjectSkip[] }> {
      const next = new Map<string, ResolvedProject[]>()
      const projects: ResolvedProject[] = []
      const skipped: ProjectSkip[] = []
      for (const repo of repoList()) {
        const results = await resolveRepo(repo)
        note(results)
        for (const r of results) {
          if (r.ok) {
            projects.push(r.project)
            next.set(repo, [...(next.get(repo) ?? []), r.project])
          } else skipped.push(r.skip)
        }
      }
      cache = next
      return { projects, skipped }
    },

    /** Re-reads one repo (use at request start). With `projectId`, picks that project when the repo has several. */
    async resolveForRepo(repo: string, projectId?: string): Promise<ResolveResult> {
      const results = await resolveRepo(repo)
      note(results)
      const pick = (projectId && results.find((r) => r.ok && r.project.projectId === projectId)) || results[0]!
      if (pick.ok) {
        const others = (cache.get(repo) ?? []).filter((p) => p.projectId !== pick.project.projectId)
        cache.set(repo, [...others, pick.project])
      } else if (projectId) cache.set(repo, (cache.get(repo) ?? []).filter((p) => p.projectId !== projectId))
      else cache.delete(repo)
      return pick
    },

    /** From the latest resolution (resolveAll / resolveForRepo). */
    projectFor(origin: string, projectId: string): ResolvedProject | undefined {
      for (const list of cache.values()) {
        const p = list.find((x) => x.projectId === projectId && sameOrigin(x.origin, origin))
        if (p) return p
      }
      return undefined
    },
  }
}
