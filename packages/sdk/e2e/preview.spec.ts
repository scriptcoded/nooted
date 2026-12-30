import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, request as pwRequest, test, type Page } from '@playwright/test'
import { ADMIN_EMAIL, NOOTED_URL, PLAYGROUND_URL, STORAGE_STATE } from './env.ts'
import { debugNooted, listItems, readProject, seedRealToken, waitForRuntime } from './helpers.ts'

const host = (page: Page) => page.locator('#nooted-host')
const fab = (page: Page) => host(page).locator('.title')
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Request a change' })
const note = (page: Page) => host(page).getByRole('textbox', { name: /^(What should change|Something still off)\?$/ })

// The console only issues links for an https preview URL, and the playground is http, so the token is inserted
// the way the console route stores it (hash only, bound to a request and to the playground origin).
function seedPreviewToken(itemId: string): string {
  const { id: projectId, dataDir } = readProject()
  const token = `nt_${randomBytes(32).toString('base64url')}`
  const db = new DatabaseSync(join(dataDir, 'nooted.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(ADMIN_EMAIL) as { id: string }
    const now = Date.now()
    db.prepare(
      'INSERT INTO upload_tokens (id, hash, user_id, project_id, expires_at, revoked_at, created_at, item_id, audience_origin) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)',
    ).run(randomUUID(), createHash('sha256').update(token).digest('hex'), user.id, projectId, now + 4 * 3_600_000, now, itemId, PLAYGROUND_URL)
  } finally {
    db.close()
  }
  return token
}

test('a preview link reports onto its request, tab-only, with the bar forced on', async ({ page, browser }) => {
  // The request: a plain report through an ordinary signed-in session.
  const original = `preview original ${Date.now()}`
  const seeder = await browser.newPage()
  await debugNooted(seeder)
  await seeder.addInitScript(() => localStorage.setItem('nooted:enabled', '1'))
  await seedRealToken(seeder)
  await seeder.goto('/')
  await waitForRuntime(seeder)
  const created = seeder.waitForResponse((r) => r.url().endsWith('/api/sdk/reports') && r.request().method() === 'POST')
  await fab(seeder).click()
  await note(seeder).fill(original)
  await host(seeder).getByRole('button', { name: 'Send', exact: true }).click()
  const itemId = ((await (await created).json()) as { id: string }).id
  await seeder.close()
  expect((await listItems()).some((i) => i.id === itemId)).toBe(true)

  const token = seedPreviewToken(itemId)

  // The preview tab: nothing enabled, no sign-in asked.
  await debugNooted(page)
  await page.goto(`/#nooted=${token}`)
  await waitForRuntime(page)
  await expect(fab(page)).toBeVisible()
  expect(new URL(page.url()).hash).toBe('')
  expect(await page.evaluate(() => localStorage.getItem('nooted:enabled'))).toBeNull()
  expect(await page.evaluate(() => JSON.stringify(Object.entries(localStorage)))).not.toContain(token)
  // init() is the app's own "on for this device" call (it sets the flag by design), so it comes after the flag
  // checks: even with button: false the preview tab keeps its bar.
  await page.evaluate(() => window.nooted?.init({ button: false }))
  await expect(fab(page)).toBeVisible()

  const text = `preview report ${Date.now()}`
  const reply = page.waitForResponse((r) => r.url().endsWith('/api/sdk/reports') && r.request().method() === 'POST')
  await expect(host(page)).toContainText('On the request you’re reviewing')
  await fab(page).click()
  await expect(dialog(page)).toBeVisible()
  await note(page).fill(text)
  await host(page).getByRole('button', { name: 'Send', exact: true }).click()
  const response = await reply
  expect(response.status()).toBe(201)
  const body = (await response.json()) as { id: string; commentId: string }
  expect(body.id).toBe(itemId)

  // A report comment on the same request, and no new request.
  expect((await listItems()).filter((i) => i.id !== itemId && i.note === text)).toHaveLength(0)
  const api = await pwRequest.newContext({ storageState: STORAGE_STATE })
  try {
    const detail = (await (await api.get(`${NOOTED_URL}/api/projects/${readProject().id}/feedback/${itemId}`)).json()) as {
      comments: { id: string; kind: string; body: string }[]
    }
    const reports = detail.comments.filter((c) => c.kind === 'report')
    expect(reports.map((c) => c.body)).toEqual([original, text])
    expect(reports[1]!.id).toBe(body.commentId)
  } finally {
    await api.dispose()
  }
})
