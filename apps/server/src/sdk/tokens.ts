import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createMiddleware } from 'hono/factory'
import type { Kysely } from 'kysely'
import type { DB } from '../db/schema.ts'

export const UPLOAD_TOKEN_TTL_MS = 12 * 60 * 60 * 1000
export const PREVIEW_TOKEN_TTL_MS = 4 * 60 * 60 * 1000
const TOKEN_PREFIX = 'nt_'

// itemId and audienceOrigin are set for a preview token (bound to one request and one origin), null otherwise.
export type UploadContext = {
  tokenId: string
  userId: string
  projectId: string
  expiresAt: number
  itemId: string | null
  audienceOrigin: string | null
}
export type UploadEnv = { Variables: { upload: UploadContext } }

export const hashUploadToken = (token: string) => createHash('sha256').update(token).digest('hex')

export async function issueUploadToken(
  db: Kysely<DB>,
  params: { userId: string; projectId: string },
): Promise<{ token: string; expiresAt: number }> {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
  const now = Date.now()
  const expiresAt = now + UPLOAD_TOKEN_TTL_MS
  await db
    .insertInto('upload_tokens')
    .values({
      id: randomUUID(),
      hash: hashUploadToken(token),
      user_id: params.userId,
      project_id: params.projectId,
      expires_at: expiresAt,
      revoked_at: null,
      created_at: now,
    })
    .execute()
  return { token, expiresAt }
}

export async function issuePreviewToken(
  db: Kysely<DB>,
  params: { userId: string; projectId: string; itemId: string; audienceOrigin: string },
): Promise<{ token: string; expiresAt: number }> {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
  const now = Date.now()
  const expiresAt = now + PREVIEW_TOKEN_TTL_MS
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('upload_tokens')
      .set({ revoked_at: now })
      .where('user_id', '=', params.userId)
      .where('item_id', '=', params.itemId)
      .where('revoked_at', 'is', null)
      .execute()
    await trx
      .insertInto('upload_tokens')
      .values({
        id: randomUUID(),
        hash: hashUploadToken(token),
        user_id: params.userId,
        project_id: params.projectId,
        expires_at: expiresAt,
        revoked_at: null,
        created_at: now,
        item_id: params.itemId,
        audience_origin: params.audienceOrigin,
      })
      .execute()
  })
  return { token, expiresAt }
}

// Returns the token row whatever its state, or undefined if unknown.
export function findUploadToken(db: Kysely<DB>, token: string) {
  return db.selectFrom('upload_tokens').selectAll().where('hash', '=', hashUploadToken(token)).executeTakeFirst()
}

// A preview token also ends with its request (Done or Dismissed) or when the request is gone.
export async function verifyUploadToken(db: Kysely<DB>, token: string): Promise<UploadContext | null> {
  const row = await db
    .selectFrom('upload_tokens')
    .leftJoin('feedback_items', 'feedback_items.id', 'upload_tokens.item_id')
    .select([
      'upload_tokens.id',
      'upload_tokens.user_id',
      'upload_tokens.project_id',
      'upload_tokens.expires_at',
      'upload_tokens.revoked_at',
      'upload_tokens.item_id',
      'upload_tokens.audience_origin',
      'feedback_items.status as item_status',
    ])
    .where('upload_tokens.hash', '=', hashUploadToken(token))
    .executeTakeFirst()
  if (!row || row.revoked_at !== null || row.expires_at <= Date.now()) return null
  if (row.item_id !== null && (row.item_status === null || row.item_status === 'done' || row.item_status === 'dismissed')) return null
  return {
    tokenId: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    expiresAt: row.expires_at,
    itemId: row.item_id,
    audienceOrigin: row.audience_origin,
  }
}

export async function revokeUploadToken(db: Kysely<DB>, token: string): Promise<void> {
  await db
    .updateTable('upload_tokens')
    .set({ revoked_at: Date.now() })
    .where('hash', '=', hashUploadToken(token))
    .where('revoked_at', 'is', null)
    .execute()
}

export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer (nt_\S+)$/.exec(header ?? '')
  return match?.[1] ?? null
}

// Reads only `Authorization: Bearer nt_...`. Cookies are ignored. Preview tokens are rejected (401) unless
// the route sets `allowPreview`.
export function requireUploadToken(deps: { db: Kysely<DB> }, opts: { allowPreview?: boolean } = {}) {
  return createMiddleware<UploadEnv>(async (c, next) => {
    const token = bearerToken(c.req.header('authorization'))
    const verified = token ? await verifyUploadToken(deps.db, token) : null
    if (!verified || (verified.itemId !== null && !opts.allowPreview)) return c.json({ error: 'unauthorized' as const }, 401)
    c.set('upload', verified)
    return next()
  })
}
