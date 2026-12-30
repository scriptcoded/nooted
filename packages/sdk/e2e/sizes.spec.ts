import { randomUUID } from 'node:crypto'
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { arrow, captureAfter, dialog, dock, fab, grip, hide, host, note, pointButton, setup, tab } from './capture-helpers.ts'
import { NOOTED_URL, PLAYGROUND_URL, STORAGE_STATE } from './env.ts'
import { discussion, MIN, PILE, round1, round2, seedRequest, started, type Seed } from './request-seeds.ts'

// The sizes of the console and the bar. They follow the pointer, not the width of the window.

const height = async (l: Locator) => Math.round((await l.boundingBox())!.height)
const width = async (l: Locator) => Math.round((await l.boundingBox())!.width)
const fontSize = (l: Locator) => l.evaluate((el) => getComputedStyle(el).fontSize)

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS
  if (!dir) return
  await page.waitForTimeout(350)
  await page.screenshot({ path: `${dir}/${name}.png` })
}

const review: Seed = { note: PILE, status: 'in_progress', history: [started], said: [...discussion, ...round1, round2[0]!, { by: 'agent', text: 'The card count moved below the discard pile.', ago: 20 * MIN }], activity: { state: 'waiting', ago: 12 * MIN }, preview: 'ready' }
const finished: Seed = { ...review, status: 'done', activity: undefined, history: [started, { from: 'in_progress', to: 'approved', by: 'Malcolm', ago: 15 * MIN }, { from: 'approved', to: 'done', by: 'Claude Code', kind: 'agent', ago: 10 * MIN }] }

const touch = { hasTouch: true, isMobile: true }

/** Every button in `root` that can be seen and is lower than `min`. Text inside a sentence is measured with its padding. */
async function lowButtons(root: Locator, min: number): Promise<string[]> {
  const low: string[] = []
  for (const b of await root.locator('button, summary, [role=button], input:not([type=checkbox])').all()) {
    const box = await b.boundingBox()
    if (box && box.width > 1 && box.height < min - 0.5) low.push(`${(await b.getAttribute('aria-label')) ?? (await b.innerText())}: ${box.height}`)
  }
  return low
}

test.describe('console', () => {
  let ids: { projectId: string; review: string; done: string }
  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: STORAGE_STATE, baseURL: NOOTED_URL })
    const { id: projectId } = (await (await context.request.post(`${NOOTED_URL}/api/projects`, { data: { name: `sizes ${randomUUID().slice(0, 4)}` } })).json()) as { id: string }
    ids = { projectId, review: seedRequest(projectId, review), done: seedRequest(projectId, finished) }
    await context.close()
  })
  const open = async (browser: Browser, options: Parameters<Browser['newContext']>[0], id: 'review' | 'done' = 'review'): Promise<[Page, BrowserContext]> => {
    const context = await browser.newContext({ storageState: STORAGE_STATE, baseURL: NOOTED_URL, ...options })
    const page = await context.newPage()
    await page.goto(`${NOOTED_URL}/projects/${ids.projectId}/feedback/${ids[id]}`)
    await expect(page.getByTestId('status-title')).toBeVisible()
    return [page, context]
  }

  test('compact with a mouse', async ({ browser }) => {
    const [page, context] = await open(browser, { viewport: { width: 1280, height: 900 } })
    await shot(page, 'console-mouse')
    const side = page.getByRole('complementary', { name: 'Request list' })
    expect(await width(side)).toBe(256)
    expect(await side.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0) // the long title is cut
    expect(await height(side.locator('[aria-current=page]'))).toBe(32)
    expect(await fontSize(side.locator('[aria-current=page]'))).toBe('14px')
    expect(await height(page.getByTestId('open-preview'))).toBe(36)
    expect(await fontSize(page.getByTestId('comment-input'))).toBe('15px')
    expect(await fontSize(page.getByRole('heading', { level: 1 }))).toBe('24px')
    expect(await height(page.getByTestId('older-round').locator('summary'))).toBe(48)
    expect(await width(page.locator('main'))).toBe(760)
    const empty = await height(page.getByTestId('status-box'))
    expect(empty).toBeGreaterThan(150)
    expect(empty).toBeLessThan(170)

    // Grows with the text, scrolls after 8 lines, and shrinks back.
    const field = page.getByTestId('comment-input')
    const one = await height(field)
    await field.fill('a\nb\nc')
    expect(await height(field)).toBe(one + 45)
    await field.fill('a\n'.repeat(30))
    expect(await height(field)).toBe(188)
    await field.fill('')
    expect(await height(field)).toBe(one)
    await context.close()
  })

  test('done has no comment field and is low', async ({ browser }) => {
    const [page, context] = await open(browser, { viewport: { width: 1280, height: 900 } }, 'done')
    await expect(page.getByTestId('comment-input')).toHaveCount(0)
    expect(await height(page.getByTestId('status-box'))).toBeLessThan(100)
    await context.close()
  })

  test('a narrow window on a computer keeps the compact sizes', async ({ browser }) => {
    const [page, context] = await open(browser, { viewport: { width: 400, height: 800 } })
    expect(await height(page.getByTestId('open-preview'))).toBe(36)
    expect(await fontSize(page.getByTestId('comment-input'))).toBe('15px')
    await page.getByTestId('open-request-list').click()
    expect(await height(page.getByRole('dialog').locator('[aria-current=page]'))).toBe(32)
    await shot(page, 'console-narrow-mouse')
    await context.close()
  })

  for (const [name, viewport] of [['phone', { width: 390, height: 844 }], ['tablet', { width: 1180, height: 820 }]] as const) {
    test(`44 px on touch: ${name}`, async ({ browser }) => {
      const [page, context] = await open(browser, { viewport, ...touch })
      await shot(page, `console-${name}`)
      expect(await fontSize(page.getByTestId('comment-input'))).toBe('16px')
      // The status in the facts is a line of text; its tappable area is larger than its box.
      expect((await lowButtons(page.locator('main'), 44)).filter((b) => !b.includes('In progress'))).toEqual([])
      if (name === 'phone') await page.getByTestId('open-request-list').click()
      const list = name === 'phone' ? page.getByRole('dialog') : page.getByRole('complementary')
      expect(await height(list.locator('[aria-current=page]'))).toBe(44)
      expect(await fontSize(list.getByRole('searchbox'))).toBe('16px')
      await context.close()
    })
  }

  test('four long options wrap on a phone', async ({ browser }) => {
    const long = ['Move the deck aside and make the top card of the pile bigger', 'Keep the overlap, but put the discard pile in front of decks', 'Do both, and also show the card count right below the pile o', 'x'.repeat(60)]
    expect(long.map((a) => a.length)).toEqual([60, 60, 60, 60])
    const id = seedRequest(ids.projectId, { note: PILE, said: [{ by: 'agent', text: 'The pile is hidden.', question: 'What should I do about the pile?', options: long.map((label) => ({ label })), ago: 5 * MIN }], activity: { state: 'waiting' } })
    for (const colorScheme of ['light', 'dark'] as const) {
      const context = await browser.newContext({ storageState: STORAGE_STATE, baseURL: NOOTED_URL, viewport: { width: 390, height: 844 }, colorScheme, ...touch })
      const page = await context.newPage()
      await page.goto(`${NOOTED_URL}/projects/${ids.projectId}/feedback/${id}`)
      const group = page.getByRole('radiogroup', { name: 'Your answer to the agent' })
      await group.getByRole('radio').nth(1).check()
      await shot(page, `answers-long-touch-${colorScheme}`)
      for (const button of await group.locator('label').all()) {
        expect(await height(button)).toBeGreaterThanOrEqual(44)
        expect(await button.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
      await context.close()
    }
  })

  test('the other pages: projects, settings, agents', async ({ browser }) => {
    for (const [name, options, control] of [['mouse', { viewport: { width: 1280, height: 900 } }, 36], ['touch', { viewport: { width: 390, height: 844 }, ...touch }, 44]] as const) {
      const context = await browser.newContext({ storageState: STORAGE_STATE, baseURL: NOOTED_URL, ...options })
      const page = await context.newPage()
      await page.goto(`${NOOTED_URL}/`)
      const row = page.getByRole('row').nth(1)
      await expect(row).toBeVisible()
      expect(await height(row)).toBeGreaterThanOrEqual(56)
      expect(await height(page.getByRole('button', { name: 'New project' }))).toBe(control)
      await shot(page, `projects-${name}`)
      await page.goto(`${NOOTED_URL}/projects/${ids.projectId}/settings`)
      const field = page.locator('.MuiOutlinedInput-root').first()
      await expect(field).toBeVisible()
      expect(await height(field)).toBe(control)
      await shot(page, `settings-${name}`)
      if (control === 44) expect(await lowButtons(page.locator('main'), 44)).toEqual([])
      await page.goto(`${NOOTED_URL}/settings/agents`)
      await expect(page.getByRole('heading', { name: 'Connected agents' })).toBeVisible()
      await shot(page, `agents-${name}`)
      await page.goto(`${NOOTED_URL}/projects/${ids.projectId}`)
      await expect(page.getByTestId('feedback-row').first()).toBeVisible()
      await shot(page, `list-${name}`)
      await context.close()
    }
  })
})

test.describe('bar with a mouse', () => {
  test('buttons, text, drawer and thumbnails', async ({ page }) => {
    await setup(page)
    expect([await width(dock(page)), await height(dock(page))]).toEqual([420, 49])
    expect([await width(arrow(page)), await height(arrow(page))]).toEqual([40, 40])
    expect(await fontSize(fab(page))).toBe('14px')
    const [arrowAt, hideAt] = [await arrow(page).boundingBox(), await hide(page).boundingBox()]
    await captureAfter(page, 'see ', '#fx-counter')
    expect([await arrow(page).boundingBox(), await hide(page).boundingBox()]).toEqual([arrowAt, hideAt])
    expect(await height(host(page).getByRole('button', { name: 'Send', exact: true }))).toBe(38)
    expect(await height(pointButton(page))).toBe(36)
    const thumb = host(page).locator('.thumb')
    expect([await width(thumb), await height(thumb)]).toEqual([64, 42])
    await shot(page, 'bar-drawer-mouse')
    await hide(page).click()
    expect(await height(dock(page))).toBe(36)
  })

  test('dragged into all four corners, and to an edge by its centre', async ({ page }) => {
    await setup(page)
    const drag = async (x: number, y: number) => {
      const b = (await grip(page).boundingBox())!
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
      await page.mouse.down()
      await page.mouse.move(x, y, { steps: 8 })
      await page.mouse.up()
      await page.waitForTimeout(250)
      return (await dock(page).boundingBox())!
    }
    let b = await drag(5, 700)
    expect([b.x, b.y + b.height]).toEqual([0, 720])
    b = await drag(1000, 700)
    expect([b.x + b.width, b.y + b.height]).toEqual([1280, 720])
    b = await drag(1000, 5)
    expect([b.x + b.width, b.y]).toEqual([1280, 0])
    b = await drag(5, 5)
    expect([b.x, b.y]).toEqual([0, 0])
    // On a side, all the way down and up.
    b = await drag(5 - 200, 360)
    expect([b.x, b.width, b.height]).toEqual([0, 50, 352])
    await shot(page, 'bar-left-mouse')
    b = await drag(20, 440)
    expect([b.x, b.width, b.y + b.height]).toEqual([0, 50, 720])
    b = await drag(20, -40)
    expect([b.x, b.y]).toEqual([0, 0])
  })

  test('on a side: drawer, capture controls and tab', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('nooted:place', JSON.stringify({ edge: 'right', right: 0, low: 100 })))
    await setup(page)
    await arrow(page).click()
    await expect(dialog(page)).toBeVisible()
    expect(await width(dock(page))).toBe(470)
    expect(await height(dock(page))).toBeGreaterThanOrEqual(352)
    await shot(page, 'bar-right-drawer-mouse')
    await pointButton(page).click()
    await expect(host(page).getByRole('button', { name: 'Done' })).toBeVisible()
    expect(await width(dock(page))).toBe(176)
    await shot(page, 'bar-right-mode-mouse')
    await page.keyboard.press('Escape')
    await hide(page).click()
    await expect(tab(page)).toBeVisible()
    expect(await width(dock(page))).toBe(36)
  })
})

test('bar on touch: large buttons, full width on a phone', async ({ browser }) => {
  for (const [name, viewport, wide] of [['phone', { width: 390, height: 844 }, 390], ['tablet', { width: 1180, height: 820 }, 420]] as const) {
    const context = await browser.newContext({ baseURL: PLAYGROUND_URL, viewport, ...touch })
    const page = await context.newPage()
    await setup(page)
    expect([await width(dock(page)), await height(dock(page))]).toEqual([wide, 56])
    await shot(page, `bar-${name}`)
    await arrow(page).click()
    await expect(note(page)).toBeVisible()
    expect(await fontSize(note(page))).toBe('16px')
    expect(await lowButtons(dock(page), 44)).toEqual([])
    expect(await height(host(page).getByRole('button', { name: 'Send', exact: true }))).toBe(48)
    await shot(page, `bar-drawer-${name}`)
    await context.close()
  }
})
