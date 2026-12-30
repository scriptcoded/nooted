import { parse } from 'yaml'
import { z } from 'zod'
import { readCommittedFile } from './git.ts'
import { normalizeOrigin } from './origin.ts'
import type { Spawner } from './spawn.ts'

export const REPO_CONFIG_PATH = '.nooted/runner.yml'

/** Requested exactly as written here, so it is not normalized. */
const versionUrl = z.string().refine((v) => {
  const u = URL.canParse(v) ? new URL(v) : null
  return u?.protocol === 'https:' && !u.username && !u.password
}, 'must be an https URL without a user name or password')

/** How merged changes reach production, and where the app says which commit it runs. */
const deploySchema = z
  .strictObject({
    release: z.enum(['github_release', 'push_to_main']),
    dev: versionUrl.optional(),
    production: versionUrl.optional(),
  })
  .superRefine((d, ctx) => {
    if (d.release === 'push_to_main') {
      if (d.dev !== undefined) ctx.addIssue({ code: 'custom', path: ['dev'], message: 'only a github_release project has a dev environment' })
      if (d.production === undefined) ctx.addIssue({ code: 'custom', path: ['production'], message: 'is required for push_to_main' })
    } else if (d.dev === undefined && d.production === undefined) {
      ctx.addIssue({ code: 'custom', message: 'needs a dev or a production URL' })
    }
  })

export type DeploySettings = z.output<typeof deploySchema>

const repoSettingsSchema = z.strictObject({
  /** The project's Nooted origin; must be in the global `origins` to take effect. */
  url: z.string().transform((v, ctx) => {
    try {
      return normalizeOrigin(v)
    } catch (err) {
      ctx.addIssue({ code: 'custom', message: (err as Error).message })
      return z.NEVER
    }
  }),
  /** Nooted project id. */
  project: z.string().min(1),
  model: z.string().min(1).optional(),
  costLimitUsd: z.number().positive().optional(),
  /** Extra protected paths; they only add to the built-in list. */
  protectedPaths: z.array(z.string().min(1)).optional(),
  remote: z.string().min(1).optional(),
  deploy: deploySchema.optional(),
})

export type RepoSettings = z.output<typeof repoSettingsSchema>

/** The settings file is invalid; the message names `<repo>:.nooted/runner.yml` and the key. */
export class RepoConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RepoConfigError'
  }
}

/** Parses and validates file content. `label` is used in messages (default `.nooted/runner.yml`). */
export function parseRepoSettings(text: string, label: string = REPO_CONFIG_PATH): RepoSettings {
  let doc: unknown
  try {
    doc = parse(text)
  } catch (err) {
    throw new RepoConfigError(`${label} is not valid YAML: ${(err as Error).message.split('\n')[0]}`)
  }
  const parsed = repoSettingsSchema.safeParse(doc ?? {})
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => {
      const key = i.code === 'unrecognized_keys' ? i.keys.map((k) => `unknown key "${k}"`).join(', ') : `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`
      return key
    })
    throw new RepoConfigError(`${label}: ${issues.join('; ')}`)
  }
  return parsed.data
}

/**
 * Reads `.nooted/runner.yml` as COMMITTED on the repo's default branch (remote-tracking ref first, local
 * branch as fallback) via git; never the working tree, never a worktree. Returns null when the file does not
 * exist on that branch. It does NOT fetch: the caller fetches when it prepares the repo, so this stays cheap
 * enough to run at the start of every request. Throws RepoConfigError for an invalid file and a plain Error
 * (naming the repo) for a git failure.
 */
export async function loadRepoSettings({
  spawner,
  repo,
  remote,
}: {
  spawner: Spawner
  repo: string
  remote: string
}): Promise<RepoSettings | null> {
  const label = `${repo}:${REPO_CONFIG_PATH}`
  let file: { content: string; ref: string } | null
  try {
    file = await readCommittedFile(spawner, { repo, remote, path: REPO_CONFIG_PATH })
  } catch (err) {
    throw new Error(`could not read ${label}: ${(err as Error).message}`)
  }
  if (!file) return null
  return parseRepoSettings(file.content, label)
}
