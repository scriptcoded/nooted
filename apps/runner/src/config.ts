import { existsSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { isGitAddress, parseGitAddress, redactEntry } from './clones.ts'
import { normalizeOrigin } from './origin.ts'
import { readTunnelId } from './preview-domain.ts'

const MINUTE = 60_000

/** Default locations, honouring XDG_CONFIG_HOME / XDG_STATE_HOME. */
export type DefaultPaths = {
  configDir: string
  configFile: string
  /** Legacy single token file (adopted for the old-style config's url). */
  authFile: string
  /** Per-origin token files live here. */
  authDir: string
  stateDir: string
  stateFile: string
  logDir: string
}

export function defaultPaths(env: NodeJS.ProcessEnv = process.env): DefaultPaths {
  const home = env.HOME || homedir()
  const configDir = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'nooted-runner')
  const stateDir = join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'nooted-runner')
  return {
    configDir,
    configFile: join(configDir, 'config.json'),
    authFile: join(configDir, 'auth.json'),
    authDir: join(configDir, 'auth'),
    stateDir,
    stateFile: join(stateDir, 'state.json'),
    logDir: join(stateDir, 'logs'),
  }
}

const projectSchema = z.strictObject({
  /** Nooted project id. */
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  /** Absolute path of the main checkout (must contain .git). */
  repo: z.string().min(1),
  model: z.string().min(1).optional(),
  costLimitUsd: z.number().positive().optional(),
  /** Extra paths (relative to the repo) that release refuses to ship. */
  protectedPaths: z.array(z.string().min(1)).optional(),
  remote: z.string().min(1).default('origin'),
})

/** A bare host name of at least two labels, short enough for `nooted-<26>.` in front of it. */
const DOMAIN_RE = /^(?=.{1,219}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/

const previewDomainSchema = z.strictObject({
  /** Previews are reached at `https://nooted-<random>.<domain>`. */
  domain: z
    .string()
    .transform((d) => d.toLowerCase())
    .refine((d) => DOMAIN_RE.test(d), 'must be a bare domain name such as example.com (no scheme, port, path or wildcard)'),
  /** Absolute path of the named tunnel's credentials file, written by `cloudflared tunnel create`. */
  credentialsFile: z.string().min(1),
})

const configSchema = z.strictObject({
  /** Old-style: the Nooted origin of the `projects[]` entries (no trailing slash). Also an implicit trusted origin. */
  url: z.url().transform((u) => u.replace(/\/+$/, '')).optional(),
  /** Git repos to watch (absolute paths or git addresses); their settings come from `.nooted/runner.yml`. */
  repos: z.array(z.string().min(1)).default([]),
  /** Trusted Nooted origins (normalized, deduped). */
  origins: z
    .array(
      z.string().transform((v, ctx) => {
        try {
          return normalizeOrigin(v)
        } catch (err) {
          ctx.addIssue({ code: 'custom', message: (err as Error).message })
          return z.NEVER
        }
      }),
    )
    .transform((a) => [...new Set(a)])
    .default([]),
  /** Old-style project entries; also the global override for a repo listed in `repos`. */
  projects: z.array(projectSchema).default([]),
  /** Ceiling for any per-request cost limit, whatever the source. */
  maxCostLimitUsd: z.number().positive().default(20),
  maxActive: z.number().int().positive().default(2),
  pollIntervalMs: z.number().int().positive().default(5000),
  commentDebounceMs: z.number().int().nonnegative().default(8000),
  turnTimeoutMs: z.number().int().positive().default(20 * MINUTE),
  triageTimeoutMs: z.number().int().positive().default(5 * MINUTE),
  portBase: z.number().int().min(1).max(65535).default(4900),
  portCount: z.number().int().positive().default(100),
  chromiumPath: z.string().min(1).optional(),
  /** Without it every preview gets its own quick tunnel. */
  previewDomain: previewDomainSchema.optional(),
  stateDir: z.string().min(1).optional(),
  logDir: z.string().min(1).optional(),
})

export type ProjectConfig = z.output<typeof projectSchema>
/** Validated runner configuration; stateDir/logDir are left undefined unless overridden (see resolveDirs in callers via defaultPaths). */
export type Config = z.output<typeof configSchema>

/** Reads and validates the config file (default: defaultPaths().configFile). Throws an Error with a readable message. */
export function loadConfig(path: string = defaultPaths().configFile): Config {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Config file not found: ${path}`)
    throw err
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch (err) {
    throw new Error(`Config file ${path} is not valid JSON: ${(err as Error).message}`)
  }
  const parsed = configSchema.safeParse(json)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
      .join('; ')
    throw new Error(`Invalid config ${path}: ${issues}`)
  }
  const config = parsed.data
  const bad = (m: string) => new Error(`Invalid config ${path}: ${m}`)
  if (config.repos.length === 0 && config.projects.length === 0) throw bad('list at least one repo in `repos` or one entry in `projects`')
  if (config.projects.length > 0 && !config.url) throw bad('`url` is required when `projects` is non-empty')
  const addresses = new Set<string>()
  config.repos = config.repos.filter((r) => {
    if (isGitAddress(r)) {
      let key: string
      try {
        key = parseGitAddress(r).key
      } catch (err) {
        throw bad((err as Error).message)
      }
      // The same repo written twice is one clone: keep the first spelling.
      if (addresses.has(key)) return false
      addresses.add(key)
      return true
    }
    if (!isAbsolute(r)) throw bad(`repo must be an absolute path, got ${r}`)
    if (!existsSync(join(r, '.git'))) throw bad(`${r} is not a git repository (no .git)`)
    return true
  })
  if (config.previewDomain) {
    const file = config.previewDomain.credentialsFile
    if (!isAbsolute(file)) throw bad('previewDomain.credentialsFile: must be an absolute path')
    try {
      readTunnelId(file)
    } catch (err) {
      throw bad(`previewDomain.credentialsFile: ${file} ${(err as Error).message}`)
    }
  }
  const seen = new Set<string>()
  for (const p of config.projects) {
    const label = `project "${p.name ?? p.id}" (${p.id})`
    if (seen.has(p.id)) throw new Error(`Invalid config ${path}: duplicate project id ${p.id}`)
    seen.add(p.id)
    if (!isAbsolute(p.repo)) throw new Error(`Invalid config ${path}: ${label}: repo must be an absolute path, got ${isGitAddress(p.repo) ? redactEntry(p.repo) : p.repo}`)
    if (!existsSync(join(p.repo, '.git'))) {
      throw new Error(`Invalid config ${path}: ${label}: ${p.repo} is not a git repository (no .git)`)
    }
  }
  return config
}

/** The Chromium for screenshots: the config's, else NOOTED_CHROMIUM_PATH (set by the runner image), else Playwright's own. */
export function chromiumPathOf(config: Pick<Config, 'chromiumPath'>, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return config.chromiumPath ?? (env.NOOTED_CHROMIUM_PATH || undefined)
}

/**
 * The Nooted origins the runner may talk to: the explicit `origins` plus, for an old-style config
 * (a `url` given, or `projects[]` non-empty), the normalized `url`. Logging in never adds to this.
 */
export function trustedOrigins(config: Pick<Config, 'url' | 'origins'>): string[] {
  const all = [...config.origins]
  if (config.url) all.push(normalizeOrigin(config.url))
  return [...new Set(all)]
}

/**
 * The Nooted origin a version 1 state file belongs to: the old config's `url`, or the only listed origin when
 * the config has since moved to the new shape. undefined when it cannot be told (none, or several).
 */
export function legacyOriginOf(config: Pick<Config, 'url' | 'origins'>): string | undefined {
  if (config.url) return normalizeOrigin(config.url)
  return config.origins.length === 1 ? config.origins[0] : undefined
}
