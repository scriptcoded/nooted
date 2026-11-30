import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'

export const MANIFEST_PATH = '.nooted/preview.yml'

const manifestSchema = z.strictObject({
  version: z.literal(1).optional(),
  install: z.string().optional(),
  setup: z.string().optional(),
  teardown: z.string().optional(),
  start: z.string().min(1),
  ready: z
    .strictObject({
      path: z.string().default('/'),
      timeoutSeconds: z.number().positive().default(60),
    })
    .default({ path: '/', timeoutSeconds: 60 }),
  test: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  requires: z.array(z.strictObject({ name: z.string().min(1), check: z.string().min(1) })).optional(),
})

export type PreviewManifest = z.output<typeof manifestSchema>

/** Thrown for an unreadable or invalid manifest, and by callers when a repo has none. The message names the field. */
export class ManifestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ManifestError'
  }
}

function fieldPath(path: PropertyKey[]): string {
  return path.map(String).join('.')
}

function describe(issue: z.core.$ZodIssue): string {
  const p = fieldPath(issue.path)
  if (issue.code === 'unrecognized_keys') {
    const keys = issue.keys.map((k) => (p ? `${p}.${k}` : k)).join(', ')
    return `unknown field ${keys}`
  }
  if (issue.code === 'invalid_type') {
    if (/received undefined/.test(issue.message)) return `${p || 'manifest'} is required`
    return `${p || 'manifest'} must be a ${issue.expected}`
  }
  return `${p || 'manifest'}: ${issue.message}`
}

/** Parses manifest text. Throws ManifestError naming the offending field(s). */
export function parseManifest(text: string): PreviewManifest {
  let raw: unknown
  try {
    raw = parse(text)
  } catch (err) {
    throw new ManifestError(`${MANIFEST_PATH} is not valid YAML: ${(err as Error).message}`)
  }
  const result = manifestSchema.safeParse(raw ?? {})
  if (!result.success) {
    throw new ManifestError(`Invalid ${MANIFEST_PATH}: ${result.error.issues.map(describe).join('; ')}`)
  }
  return result.data
}

function readIfPresent(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * Reads `.nooted/preview.yml` from the repo's MAIN CHECKOUT (the configured repo path).
 * Never pass a worktree path: an agent can edit its worktree's copy. Returns null when absent
 * (the runner then cannot start previews for that repo).
 */
export function loadManifest(repoPath: string): PreviewManifest | null {
  const text = readIfPresent(join(repoPath, MANIFEST_PATH))
  return text === null ? null : parseManifest(text)
}

/** Reads NOOTED.md from the main checkout; null when absent. */
export function loadGuidance(repoPath: string): string | null {
  return readIfPresent(join(repoPath, 'NOOTED.md'))
}
