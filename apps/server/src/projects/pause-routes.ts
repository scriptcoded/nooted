import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps } from '../app.ts'
import { requireUser } from '../auth/middleware.ts'
import type { AuthEnv } from '../auth/middleware.ts'
import { nowOf } from '../oauth/shared.ts'
import { validate } from '../validation.ts'
import { createPauseRepo } from './pause-repo.ts'

const body = z.object({ paused: z.boolean() })

/** `/api/agent`: everyone signed in sees whether agent work is paused, admins change it. */
export function createPauseRoutes(deps: AppDeps) {
  const pause = createPauseRepo(deps.db)
  return new Hono<AuthEnv>()
    .use(requireUser(deps))
    .get('/', async (c) => c.json({ paused: await pause.get() }))
    .put('/', validate('json', body), async (c) => {
      const user = c.var.user
      if (!user.isAdmin) return c.json({ error: 'forbidden' as const }, 403)
      if (c.req.valid('json').paused) await pause.pause(user.name || user.email, nowOf(deps))
      else await pause.resume()
      return c.json({ paused: await pause.get() })
    })
}
