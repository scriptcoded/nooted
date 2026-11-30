import { createMiddleware } from 'hono/factory'
import type { Kysely } from 'kysely'
import type { DB } from '../db/schema.ts'
import type { UploadEnv } from './tokens.ts'

export async function isOriginAllowedForProject(db: Kysely<DB>, projectId: string, origin: string): Promise<boolean> {
  const row = await db
    .selectFrom('project_origins')
    .select('origin')
    .where('project_id', '=', projectId)
    .where('origin', '=', origin)
    .executeTakeFirst()
  return row !== undefined
}

// Configured on some project, or the audience of a live preview token (not revoked, not expired, request active).
async function isOriginAllowedAnywhere(db: Kysely<DB>, origin: string): Promise<boolean> {
  const row = await db.selectFrom('project_origins').select('origin').where('origin', '=', origin).executeTakeFirst()
  if (row !== undefined) return true
  const preview = await db
    .selectFrom('upload_tokens')
    .innerJoin('feedback_items', 'feedback_items.id', 'upload_tokens.item_id')
    .select('upload_tokens.id')
    .where('upload_tokens.audience_origin', '=', origin)
    .where('upload_tokens.revoked_at', 'is', null)
    .where('upload_tokens.expires_at', '>', Date.now())
    .where('feedback_items.status', 'not in', ['done', 'dismissed'])
    .limit(1)
    .executeTakeFirst()
  return preview !== undefined
}

// Runs before token verification: a preflight carries no Authorization header, so it
// passes if the origin is configured on any project. The real request enforces the project.
export function sdkPreflight(deps: { db: Kysely<DB> }) {
  return createMiddleware(async (c, next) => {
    if (c.req.method !== 'OPTIONS') return next()
    const origin = c.req.header('origin')
    if (!origin || !(await isOriginAllowedAnywhere(deps.db, origin))) return c.body(null, 403)
    return c.body(null, 204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, DELETE',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Content-Encoding',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    })
  })
}

// Runs after token verification. Requests without an Origin header (curl, servers) pass.
export function sdkOriginCheck(deps: { db: Kysely<DB> }) {
  return createMiddleware<UploadEnv>(async (c, next) => {
    const origin = c.req.header('origin')
    if (origin === undefined) return next()
    const { audienceOrigin, projectId } = c.var.upload
    // A preview token is accepted only from its own origin; the project's list is ignored for it.
    const allowed = audienceOrigin !== null ? origin === audienceOrigin : await isOriginAllowedForProject(deps.db, projectId, origin)
    if (!allowed) {
      return c.json({ error: 'origin_not_allowed' as const }, 403)
    }
    await next()
    c.res.headers.set('Access-Control-Allow-Origin', origin)
    c.res.headers.append('Vary', 'Origin')
  })
}

// Wraps token verification. A 401 comes from a token the server cannot tie to a project, so the origin
// is checked against all projects instead. Without this header the browser hides the 401 from the SDK,
// which would then mistake an expired or revoked token for a network error and retry with it forever.
export function sdkCorsOnUnauthorized(deps: { db: Kysely<DB> }) {
  return createMiddleware(async (c, next) => {
    await next()
    const origin = c.req.header('origin')
    if (c.res.status === 401 && origin !== undefined && (await isOriginAllowedAnywhere(deps.db, origin))) {
      c.res.headers.set('Access-Control-Allow-Origin', origin)
      c.res.headers.append('Vary', 'Origin')
    }
  })
}
