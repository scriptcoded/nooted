import { join } from 'node:path'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { NOOTED_URL, STORAGE_STATE } from './env.ts'
import { signInMember } from './member.ts'
import { MIN, withDb } from './request-seeds.ts'

// Project settings > Agent. SHOTS=<dir> also saves pictures of it.

test.describe.configure({ mode: 'serial' })

const DAY = 24 * 60 * MIN
let projectId = ''
let context: BrowserContext

const url = () => `${NOOTED_URL}/projects/${projectId}/agent`

/** What a runner would have reported; only a running one could. */
function report(usage: object | null): void {
  withDb((db) =>
    db
      .prepare('INSERT INTO project_agent (project_id, five_hour_mark, ahead_of_pace, usage) VALUES (?, 60, 15, ?) ON CONFLICT (project_id) DO UPDATE SET usage = excluded.usage')
      .run(projectId, usage && JSON.stringify(usage)),
  )
}
const figures = (readAgo = 0) => ({
  readAt: Date.now() - readAgo,
  fiveHour: { percent: 72, resetsAt: Date.now() + 130 * MIN },
  weekly: { percent: 38, resetsAt: Date.now() + 6 * DAY },
})
function reportGo(go: object): void {
  withDb((db) => db.prepare('UPDATE project_agent SET go = ? WHERE project_id = ?').run(JSON.stringify(go), projectId))
}
const stored = () => withDb((db) => db.prepare('SELECT five_hour_mark AS five, ahead_of_pace AS ahead FROM project_agent WHERE project_id = ?').get(projectId) as { five: number; ahead: number })

async function shoot(page: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS
  if (!dir) return
  for (const scheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const [size, viewport] of [['wide', { width: 1280, height: 1000 }], ['phone', { width: 390, height: 844 }]] as const) {
      await page.setViewportSize(viewport)
      await page.screenshot({ path: join(dir, `${name}-${scheme}-${size}.png`), fullPage: true })
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 })
}

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ storageState: STORAGE_STATE, baseURL: NOOTED_URL, viewport: { width: 1280, height: 900 } })
  const created = await context.request.post(`${NOOTED_URL}/api/projects`, { data: { name: 'limits' } })
  projectId = ((await created.json()) as { id: string }).id
})
test.afterAll(async () => {
  await context?.close()
})

test('a project starts on OpenCode Go, and the page says what the runner has said about it', async () => {
  const page = await context.newPage()
  await page.goto(url())
  await expect(page.getByLabel('The agent works on')).toHaveValue('opencode_go')
  const go = page.getByRole('region', { name: 'OpenCode Go usage' })
  await expect(go.getByTestId('go-usage-unknown')).toBeVisible()
  const models = page.getByRole('region', { name: 'Models', exact: true })
  await expect(models.getByLabel('Before work starts')).toHaveValue('deepseek-v4.1-flash')
  await expect(models.getByLabel('From In progress').locator('option')).toHaveText(['DeepSeek V4.1 Flash'])
  await shoot(page, 'agent-go-unknown')

  report(null)
  reportGo({ key: 'missing', usage: null })
  await page.reload()
  await expect(go.getByTestId('go-key-missing')).toContainText('so it uses Claude')
  await expect(go).toContainText('nooted-runner go-key')
  await shoot(page, 'agent-go-no-key')

  reportGo({ key: 'rejected', usage: null })
  await page.reload()
  await expect(go.getByTestId('go-key-rejected')).toBeVisible()

  const figure = (percent: number, ahead: number) => ({ percent, resetsAt: Date.now() + ahead })
  reportGo({ key: 'ok', usage: { readAt: Date.now(), fiveHour: figure(12, 130 * MIN), weekly: figure(93, 4 * DAY), monthly: figure(41, 20 * DAY) } })
  report(figures())
  await page.reload()
  await expect(go.getByTestId('go-usage-five-hour')).toContainText('12% used')
  await expect(go.getByTestId('go-usage-weekly')).toContainText('93% used')
  await expect(go.getByTestId('go-usage-weekly')).toContainText('Waits at 90%')
  await expect(go.getByTestId('go-usage-monthly')).toContainText(/41% used.*Resets \w+day/s)
  await expect(page.getByRole('region', { name: 'Claude usage' })).toContainText('72% used')
  await expect(page.locator('main')).not.toContainText('$')
  await shoot(page, 'agent-go')
  report(null)
  await page.close()
})

test('unknown usage is said to be unknown, and old figures say when they were read', async () => {
  const page = await context.newPage()
  await page.goto(url())
  await expect(page.getByTestId('usage-unknown')).toContainText('Usage unknown')
  await shoot(page, 'agent-unknown')

  report(figures(40 * MIN))
  await page.reload()
  await expect(page.getByTestId('usage-old')).toContainText('These figures were read')
  await page.close()
})

test('shows both limits with their marks and the reset, and no money', async () => {
  report(figures())
  const page = await context.newPage()
  await page.goto(url())
  const five = page.getByTestId('usage-five-hour')
  await expect(five).toContainText('72% used')
  await expect(five).toContainText('Waits at 60%')
  await expect(five).toContainText(/Resets (today|\w+day)/)
  const weekly = page.getByTestId('usage-weekly')
  await expect(weekly).toContainText('38% used')
  await expect(weekly).toContainText('Even pace 14%')
  await expect(weekly).toContainText('Waits at 29%')
  await expect(weekly).toContainText('Allowed lead')
  await expect(weekly).toContainText(/Resets \w+day/)
  await expect(page.getByTestId('usage-old')).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText('$')
  await shoot(page, 'agent')
  await page.close()
})

test('the settings are changed with the keyboard, and wrong values are refused', async () => {
  const page = await context.newPage()
  await page.goto(url())
  const five = page.getByLabel('5-hour mark')
  const ahead = page.getByLabel('Ahead of pace by at most')
  await expect(five).toHaveValue('60')
  await expect(page.getByTestId('save-limits')).toHaveAttribute('aria-disabled', 'true')

  await five.fill('101')
  await expect(page.getByRole('alert')).toContainText('from 1 to 100')
  await five.press('Enter')
  expect(stored()).toEqual({ five: 60, ahead: 15 })
  await shoot(page, 'agent-invalid')

  await five.fill('80')
  await five.press('Tab')
  await expect(ahead).toBeFocused()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('0')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('save-limits')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  expect(stored()).toEqual({ five: 80, ahead: 0 })
  await expect(page.getByTestId('usage-five-hour')).toContainText('Waits at 80%')
  await page.reload()
  await expect(five).toHaveValue('80')
  await page.close()
})

test('the Agent page and the project settings link to each other', async () => {
  const page = await context.newPage()
  await page.goto(url())
  await page.getByRole('navigation', { name: 'Project settings' }).getByRole('link', { name: 'Project' }).click()
  await expect(page).toHaveURL(`${NOOTED_URL}/projects/${projectId}/settings`)
  await page.getByRole('tab', { name: 'Agent' }).click()
  await expect(page).toHaveURL(url())
  await expect(page.getByRole('heading', { level: 1, name: 'Agent' })).toBeVisible()
  await page.close()
})

test('on a phone both settings can be changed by touch, and nothing scrolls sideways', async ({ browser }) => {
  const phone = await browser.newContext({ storageState: STORAGE_STATE, baseURL: NOOTED_URL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await phone.newPage()
  await page.goto(url())
  for (const [label, value] of [['5-hour mark', '55'], ['Ahead of pace by at most', '20']] as const) {
    const field = page.getByLabel(label)
    await field.tap()
    await field.fill(value)
    expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  await page.getByTestId('save-limits').tap()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  expect(stored()).toEqual({ five: 55, ahead: 20 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  await phone.close()
})

test('the models are chosen for before work starts and from In progress, and kept', async () => {
  const page = await context.newPage()
  await page.goto(url())
  const claude = page.getByRole('region', { name: 'Claude models' })
  const before = claude.getByLabel('Before work starts')
  const work = claude.getByLabel('From In progress')
  await expect(before).toHaveValue('sonnet')
  await expect(work).toHaveValue('opus')
  await expect(work.locator('option')).toHaveText(['Sonnet', 'Opus'])
  await work.selectOption('sonnet')
  await page.getByTestId('save-models').click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await page.reload()
  await expect(work).toHaveValue('sonnet')
  await expect(before).toHaveValue('sonnet')
  await shoot(page, 'agent-models')
  await page.close()
})

test('the provider is chosen per project and kept, and Claude’s sections lose the prefix', async () => {
  const page = await context.newPage()
  await page.goto(url())
  const provider = page.getByLabel('The agent works on')
  await expect(provider.locator('option')).toHaveText(['Claude', 'OpenCode Go'])
  await provider.selectOption('claude')
  await page.getByTestId('save-provider').click()
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible()
  await page.reload()
  await expect(provider).toHaveValue('claude')
  await expect(page.getByRole('region', { name: 'OpenCode Go usage' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Claude usage' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Usage', exact: true })).toBeVisible()
  await expect(page.getByLabel('From In progress')).toHaveValue('sonnet')
  await shoot(page, 'agent-claude')
  await provider.selectOption('opencode_go')
  await page.getByTestId('save-provider').click()
  await expect(page.getByRole('region', { name: 'OpenCode Go usage' })).toBeVisible()
  await page.close()
})

test('a member sees only that the page is for admins', async ({ browser }) => {
  const member = await signInMember(browser, projectId)
  const page = await member.newPage()
  await page.goto(url())
  await expect(page.getByTestId('agent-admins-only')).toBeVisible()
  await shoot(page, 'agent-member')
  await expect(page.locator('main')).not.toContainText(/%|Usage|mark/)
  await expect(page.getByLabel('5-hour mark')).toHaveCount(0)
  expect((await member.request.get(`${NOOTED_URL}/api/projects/${projectId}/agent`)).status()).toBe(403)
  await expect(page.getByLabel('From In progress')).toHaveCount(0)
  // The old screens offer members no way in: the settings address leads to the requests.
  await page.goto(`${NOOTED_URL}/projects/${projectId}/settings`)
  await expect(page).toHaveURL(`${NOOTED_URL}/projects/${projectId}`)
  await expect(page.getByRole('tab', { name: 'Feedback' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Settings' })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Agent' })).toHaveCount(0)
  await shoot(page, 'member-old-project')
  await page.goto(`${NOOTED_URL}/`)
  await expect(page.getByRole('columnheader', { name: 'Name' })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Public key' })).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText('pk_')
  await shoot(page, 'member-projects')
  await member.close()
})

test('an admin has the Settings tab and the public keys', async () => {
  const page = await context.newPage()
  await page.goto(`${NOOTED_URL}/projects/${projectId}/settings`)
  await expect(page.getByRole('tab', { name: 'Settings' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Public key' })).toHaveValue(/^pk_/)
  await page.goto(`${NOOTED_URL}/`)
  await expect(page.getByRole('columnheader', { name: 'Public key' })).toBeVisible()
  await page.close()
})
