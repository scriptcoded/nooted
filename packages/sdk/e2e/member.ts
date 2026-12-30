import type { Browser, BrowserContext } from '@playwright/test'
import { ADMIN_PASSWORD, NOOTED_URL, STORAGE_STATE } from './env.ts'

/** Dex's second user: a member who is not an admin. */
export const MEMBER_EMAIL = 'dev@example.com'

/** A signed-in context of a member of the project. */
export async function signInMember(browser: Browser, projectId: string): Promise<BrowserContext> {
  const admin = await browser.newContext({ storageState: STORAGE_STATE })
  await admin.request.post(`${NOOTED_URL}/api/projects/${projectId}/members`, { data: { email: MEMBER_EMAIL } })
  await admin.close()
  const context = await browser.newContext({ baseURL: NOOTED_URL, viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  await page.goto(`${NOOTED_URL}/auth/login`)
  await page.locator('input[name="login"]').fill(MEMBER_EMAIL)
  await page.locator('input[name="password"]').fill(ADMIN_PASSWORD)
  await page.locator('button[type="submit"]').click()
  await page.waitForURL((url) => url.origin === NOOTED_URL && !url.pathname.startsWith('/auth/'))
  await page.close()
  return context
}
