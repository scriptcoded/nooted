import { mkdirSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { arrow, bar, barButton, captureAfter, dialog, dock, done, draftCaptures, fab, grip, hide, host, mark, note, pointButton, recordButton, setup, tab } from './capture-helpers.ts'
import { fulfillStatus, interceptReports, seedRealToken } from './helpers.ts'

const SHOTS = process.env.SHOTS
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.waitForTimeout(350)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

const box = async (page: Page) => (await dock(page).boundingBox())!

/** Drags from the middle of `from` by the pointer, through a few points. */
async function dragBy(page: Page, from: ReturnType<typeof grip>, points: [number, number][]): Promise<void> {
  const b = (await from.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  for (const [x, y] of points) await page.mouse.move(x, y, { steps: 6 })
}

test.describe('place', () => {
  test('docked at the bottom, and it does not move when the drawer opens; the arrow stays put', async ({ page }) => {
    await setup(page)
    const closed = await box(page)
    expect([closed.width, closed.height, closed.y + closed.height]).toEqual([500, 57, 720])
    await shot(page, 'bar')
    const arrowAt = await arrow(page).boundingBox()
    await arrow(page).click()
    await expect(dialog(page)).toBeVisible()
    const open = await box(page)
    expect([open.x, open.width, open.y + open.height]).toEqual([closed.x, 500, 720])
    expect(await arrow(page).boundingBox()).toEqual(arrowAt)
    await shot(page, 'drawer')
    await arrow(page).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(await box(page)).toEqual(closed)
  })

  test('dragged by the grip or the title to every edge, never floating, and remembered', async ({ page }) => {
    await setup(page)
    await dragBy(page, grip(page), [[900, 500], [1270, 300]])
    // Lifted off the edge while it is held.
    await expect.poll(async () => 1280 - (await box(page)).x - (await box(page)).width).toBe(8)
    await page.mouse.up()
    await expect.poll(async () => (await box(page)).x + (await box(page)).width).toBe(1280)
    const right = await box(page)
    expect([right.width, right.height]).toEqual([58, 392])
    await expect(dialog(page)).toHaveCount(0)
    await shot(page, 'right')

    await page.reload()
    await expect(fab(page)).toBeVisible()
    expect(await box(page)).toEqual(right)

    // The drawer opens inward and the bar stays.
    const arrowAt = await arrow(page).boundingBox()
    await arrow(page).click()
    await expect(dialog(page)).toBeVisible()
    await expect.poll(async () => (await box(page)).width).toBe(560)
    expect(await arrow(page).boundingBox()).toEqual(arrowAt)
    await shot(page, 'right-drawer')
    await arrow(page).click()

    await dragBy(page, fab(page), [[600, 300], [10, 300]])
    await page.mouse.up()
    await expect.poll(async () => (await box(page)).x).toBe(0)
    await shot(page, 'left')
    await dragBy(page, grip(page), [[400, 300], [500, 5]])
    await page.mouse.up()
    await expect.poll(async () => (await box(page)).y).toBe(0)
    expect((await box(page)).width).toBe(500)
    await expect(dialog(page)).toHaveCount(0) // a drag is not a click
    await arrow(page).click()
    await shot(page, 'top-drawer')
  })

  test('the drawer low on a side stays inside the page', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('nooted:place', JSON.stringify({ edge: 'left', right: 0, low: 328 })))
    await setup(page)
    expect((await box(page)).y).toBe(0)
    const arrowAt = await arrow(page).boundingBox()
    await arrow(page).click()
    await note(page).fill('line\n'.repeat(30))
    await expect.poll(async () => (await box(page)).height).toBeGreaterThan(400)
    const open = await box(page)
    expect(open.y).toBeGreaterThanOrEqual(0)
    expect(open.y + open.height).toBeLessThanOrEqual(720)
    expect(await arrow(page).boundingBox()).toEqual(arrowAt)
  })

  test('arrow keys on the grip move it along the edge and around the corner', async ({ page }) => {
    await setup(page)
    await grip(page).focus()
    const start = await box(page)
    await page.keyboard.press('ArrowRight')
    expect((await box(page)).x).toBe(start.x + 24)
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
    expect((await box(page)).x + 500).toBe(1280)
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => (await box(page)).width).toBe(58)
    await expect(grip(page)).toBeFocused()
    await page.keyboard.press('ArrowLeft') // across
    await expect.poll(async () => (await box(page)).x).toBe(0)
  })

  test('with reduced motion it jumps', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await setup(page)
    await grip(page).focus()
    await page.keyboard.press('ArrowUp')
    expect((await box(page)).y).toBe(0)
    expect(await dock(page).evaluate((el) => el.getAnimations().length)).toBe(0)
  })

  test('on a phone: full width, only at the top or bottom', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await setup(page)
    expect(await box(page)).toMatchObject({ x: 0, y: 0, width: 390 })
    await shot(page, 'phone')
    await dragBy(page, grip(page), [[385, 300]])
    await page.mouse.up()
    await expect.poll(async () => (await box(page)).y).toBe(0)
    await dragBy(page, grip(page), [[200, 800]])
    await page.mouse.up()
    await expect.poll(async () => (await box(page)).y + (await box(page)).height).toBe(844)
    await arrow(page).click()
    await shot(page, 'phone-drawer')
  })
})

test.describe('hiding', () => {
  test('leaves a tab where the ✕ was; it brings back the bar, or the drawer with the draft', async ({ page }) => {
    await setup(page)
    const x = (await hide(page).boundingBox())!
    await hide(page).click()
    await expect(dock(page)).toHaveCount(1)
    const t = (await tab(page).boundingBox())!
    expect(x.x + x.width / 2).toBeGreaterThan(t.x)
    expect(x.x + x.width / 2).toBeLessThan(t.x + t.width)
    await expect(tab(page)).toHaveAccessibleName('nooted: Request a change')
    await expect(tab(page)).toBeFocused()
    await expect(tab(page).locator('.pencil')).toHaveCount(0)

    // Remembered on the device.
    await page.reload()
    await expect(tab(page)).toBeVisible()
    await tab(page).click()
    await expect(hide(page)).toBeVisible()
    await expect(dialog(page)).toHaveCount(0)

    await fab(page).click()
    await note(page).fill('half a thought')
    await hide(page).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(tab(page)).toHaveAccessibleName('nooted: Request a change, draft kept')
    await expect(tab(page).locator('.pencil')).toBeVisible()
    await shot(page, 'tab')
    await tab(page).click()
    await expect(dialog(page)).toBeVisible()
    await expect(note(page)).toHaveValue('half a thought')
  })
})

test.describe('from the closed bar', () => {
  test('Screenshot starts a report and shows it in the drawer; Cancel leaves only the bar', async ({ page }) => {
    await setup(page)
    await pointButton(page).click()
    await barButton(page, 'Cancel').click()
    await expect(bar(page)).toHaveCount(0)
    await expect(dialog(page)).toHaveCount(0)
    await expect(fab(page)).toBeVisible()

    await pointButton(page).click()
    await mark(page, '#fx-counter')
    await expect(bar(page)).toContainText('1 marked')
    await shot(page, 'marking')
    await done(page)
    await expect(dialog(page)).toBeVisible()
    await expect(note(page)).toHaveValue('[1] ')
    expect(await draftCaptures(page)).toHaveLength(1)
  })

  test('recording says how long it has run, and never a limit', async ({ page }) => {
    await page.clock.install()
    await setup(page)
    await recordButton(page).click()
    await page.clock.runFor(13_000)
    await expect(bar(page)).toContainText('Recording 0:13')
    await expect(bar(page)).not.toContainText('1:00')
    await shot(page, 'recording')
  })
})

test.describe('drafts', () => {
  test('the note, captures and numbers survive a reload', async ({ page }) => {
    await setup(page)
    await captureAfter(page, 'see ', '#fx-counter')
    await page.keyboard.type('please')
    await expect(note(page)).toHaveValue('see [1] please')
    await shot(page, 'captures')
    await page.waitForTimeout(200) // the captures are written in the background
    await page.reload()
    await expect(dock(page)).toContainText('Draft')
    await expect(fab(page)).toHaveAccessibleName('nooted: Request a change, draft kept')
    await fab(page).click()
    await expect(note(page)).toHaveValue('see [1] please')
    await expect(host(page).locator('[data-nooted-card="1"]')).toContainText('Add to cart')
    await captureAfter(page, ' and ', '#fx-icon')
    expect((await draftCaptures(page)).map((c) => c.n)).toEqual([1, 2])
  })

  test('a sent draft does not come back', async ({ page }) => {
    await seedRealToken(page)
    await setup(page)
    await captureAfter(page, 'gone ', '#fx-counter')
    await host(page).getByRole('button', { name: 'Send', exact: true }).click()
    await expect(dialog(page)).toContainText('Nothing changes until someone starts the work.')
    await shot(page, 'sent')
    await page.reload()
    await expect(fab(page)).toHaveAccessibleName('nooted: Request a change')
    await fab(page).click()
    await expect(note(page)).toHaveValue('')
  })
})

test.describe('sending', () => {
  test('goes on with the drawer closed, and can be cancelled without losing anything', async ({ page }) => {
    await seedRealToken(page)
    let answer: (() => void) | undefined
    const requests = await interceptReports(page, async (route) => {
      await new Promise<void>((resolve) => (answer = resolve))
      await route.continue().catch(() => {})
    })
    await setup(page)
    await fab(page).click()
    await note(page).fill('slow one')
    await host(page).getByRole('button', { name: 'Send', exact: true }).click()
    await expect(dialog(page)).toContainText('You can keep using the page.')
    await shot(page, 'sending')
    await host(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(note(page)).toHaveValue('slow one')
    answer!()

    await host(page).getByRole('button', { name: 'Send', exact: true }).click()
    await arrow(page).click()
    await expect(dock(page)).toContainText('Sending')
    await expect(pointButton(page)).toHaveCount(0)
    await expect.poll(() => requests.length).toBe(2)
    answer!()
    await expect(dock(page)).toContainText('Sent')
    // Then it is ready for the next one.
    await expect(pointButton(page)).toBeVisible({ timeout: 10_000 })
  })

  test('a refused report: the bar says so and offers Try again, the draft is kept', async ({ page }) => {
    await seedRealToken(page)
    const requests = await interceptReports(page, (route, n) => (n === 1 ? fulfillStatus(route, 400) : route.continue()))
    await setup(page)
    await fab(page).click()
    await note(page).fill('refused')
    await host(page).getByRole('button', { name: 'Send', exact: true }).click()
    await expect(dialog(page)).toContainText('Couldn’t send your request')
    await shot(page, 'failed')
    await host(page).getByRole('button', { name: 'Edit' }).click()
    await expect(note(page)).toHaveValue('refused')
    await host(page).getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => requests.length).toBe(2)
    await expect(dialog(page)).toContainText('Nothing changes until')
  })

  test('a waiting report can be edited; only the edited one is sent', async ({ page, context }) => {
    await seedRealToken(page)
    const requests = await interceptReports(page, (route) => route.continue())
    await setup(page)
    await context.setOffline(true)
    await fab(page).click()
    await note(page).fill('first version')
    await host(page).getByRole('button', { name: 'Send', exact: true }).click()
    await expect(dialog(page)).toContainText('You’re offline. Your request is sent by itself when you’re back.')
    await shot(page, 'waiting')
    await host(page).getByRole('button', { name: 'Edit' }).click()
    await expect(note(page)).toHaveValue('first version')
    await expect(dock(page)).toHaveAttribute('data-nooted-pending', '0')
    await context.setOffline(false)
    await note(page).fill('second version')
    await host(page).getByRole('button', { name: 'Send', exact: true }).click()
    await expect(dialog(page)).toContainText('Nothing changes until')
    expect(requests.map((r) => r.payload.note)).toEqual(['second version'])
  })
})

test.describe('keys', () => {
  test('what is typed in the note is not seen by the page, the shortcut still works', async ({ page }) => {
    await setup(page)
    await page.evaluate(() => {
      const keys: string[] = ((window as unknown as { __keys: string[] }).__keys = [])
      for (const type of ['keydown', 'keyup', 'keypress']) window.addEventListener(type, (e) => keys.push((e as KeyboardEvent).key))
    })
    await page.keyboard.press('Control+Shift+.')
    await expect(note(page)).toBeFocused()
    const before = await page.evaluate(() => (window as unknown as { __keys: string[] }).__keys.length)
    await page.keyboard.type('wasd')
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    const seen = await page.evaluate((n) => (window as unknown as { __keys: string[] }).__keys.slice(n), before)
    expect(seen.filter((k) => 'wasd'.includes(k))).toEqual([])
    await fab(page).focus()
    await page.keyboard.press('Control+Shift+.')
    await expect(note(page)).toHaveValue('wasd')
  })

  test('Escape on the page is the page’s: the drawer stays', async ({ page }) => {
    await setup(page)
    await fab(page).click()
    await page.locator('#fx-counter').click()
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toBeVisible()
  })
})

test('pictures in the light and dark', async ({ page }) => {
  test.skip(!SHOTS)
  await page.emulateMedia({ colorScheme: 'dark' })
  await setup(page)
  await shot(page, 'dark-bar')
  await captureAfter(page, 'see ', '#fx-counter')
  await shot(page, 'dark-drawer')
  await host(page).locator('.row-main').click()
  await shot(page, 'dark-large')
})
