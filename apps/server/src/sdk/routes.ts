import { REPORT_LIMITS } from '@nooted/shared'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AppDeps } from '../app.ts'
import { ingestReport } from '../feedback/ingest.ts'
import { isOriginAllowedForProject, sdkCorsOnUnauthorized, sdkOriginCheck, sdkPreflight } from './cors.ts'
import { bearerToken, findUploadToken, requireUploadToken, revokeUploadToken } from './tokens.ts'
import type { UploadEnv } from './tokens.ts'

// Mounted at /api/sdk. Bearer upload tokens only; CORS limited to the token's project origins.
export function createSdkApiRoutes(deps: AppDeps) {
  const { db } = deps
  return new Hono<UploadEnv>()
    .use(sdkPreflight(deps))
    .delete('/token', async (c) => {
      const token = bearerToken(c.req.header('authorization'))
      if (!token) return c.json({ error: 'unauthorized' as const }, 401)
      // Idempotent and non-revealing: known (even revoked/expired) and unknown tokens both give 204.
      const row = await findUploadToken(db, token)
      const origin = c.req.header('origin')
      if (row && origin !== undefined) {
        const allowed = row.audience_origin !== null ? origin === row.audience_origin : await isOriginAllowedForProject(db, row.project_id, origin)
        if (!allowed) {
          return c.json({ error: 'origin_not_allowed' as const }, 403)
        }
        c.header('Access-Control-Allow-Origin', origin)
        c.header('Vary', 'Origin')
      }
      if (row) await revokeUploadToken(db, token)
      return c.body(null, 204)
    })
    .get('/token', sdkCorsOnUnauthorized(deps), requireUploadToken(deps, { allowPreview: true }), sdkOriginCheck(deps), async (c) => {
      const { itemId, userId, expiresAt } = c.var.upload
      // Only preview tokens have details to give; an ordinary token is not a thing this route knows about.
      if (itemId === null) return c.json({ error: 'not_found' as const }, 404)
      const user = await db.selectFrom('users').select(['name', 'email']).where('id', '=', userId).executeTakeFirst()
      c.header('Cache-Control', 'no-store')
      return c.json({ expiresAt, user: { name: user?.name ?? '', email: user?.email ?? '' } }, 200)
    })
    .post(
      '/reports',
      sdkCorsOnUnauthorized(deps),
      requireUploadToken(deps, { allowPreview: true }),
      sdkOriginCheck(deps),
      async (c, next) => {
        if (c.req.header('content-encoding')?.trim().toLowerCase() !== 'gzip') {
          return c.json({ error: 'unsupported_encoding' as const }, 415)
        }
        return next()
      },
      bodyLimit({
        maxSize: REPORT_LIMITS.maxCompressedBytes,
        onError: (c) => c.json({ error: 'payload_too_large' as const }, 413),
      }),
      async (c) => {
        // Hono does not decompress; these are the raw gzip bytes as received.
        const bytes = new Uint8Array(await c.req.arrayBuffer())
        const result = await ingestReport(deps, c.var.upload, bytes)
        if (result.ok) {
          return result.commentId === undefined ? c.json({ id: result.id }, result.status) : c.json({ id: result.id, commentId: result.commentId }, result.status)
        }
        if (result.status === 404 || result.status === 429) return c.json({ error: result.error }, result.status)
        if (result.error === 'invalid_report') return c.json({ error: result.error, issues: result.issues }, 400)
        if (result.status === 413) return c.json({ error: result.error }, 413)
        return c.json({ error: result.error }, 400)
      },
    )
}
