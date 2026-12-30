import { expect, test, type Page } from '@playwright/test'
import { arrow, bar, dialog, dock, done, draftCaptures, fab, host, mark, note, pointButton, setup } from './capture-helpers.ts'

const opened = (page: Page) => page.evaluate(() => document.documentElement.dataset.nootedOpened ?? '0')

async function openWithNote(page: Page, text = 'hello world'): Promise<void> {
  await fab(page).click()
  await expect(dialog(page)).toBeVisible()
  await note(page).fill(text)
}

async function minimise(page: Page): Promise<void> {
  await arrow(page).click()
  await expect(dialog(page)).toHaveCount(0)
}

async function addScreenshot(page: Page, selector = '#fx-heading'): Promise<void> {
  await pointButton(page).click()
  await expect(bar(page)).toBeVisible()
  await mark(page, selector)
  await done(page)
}

test('the page works with the drawer open and closed; the closed bar says there is a draft', async ({ page }) => {
  await setup(page)
  await openWithNote(page)
  await page.locator('#fx-counter').click()
  await expect(page.locator('#fx-count')).toHaveText('1')
  await expect(dialog(page)).toBeVisible()
  await minimise(page)
  await expect(dock(page)).toContainText('Draft')
  await page.locator('#fx-counter').click()
  await expect(page.locator('#fx-count')).toHaveText('2')
})

test('opening again restores the note, captures and caret', async ({ page }) => {
  await setup(page)
  await openWithNote(page, 'make this bigger please')
  await addScreenshot(page)
  await expect(note(page)).toHaveValue('make this bigger please [1] ')
  await note(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 9))
  await minimise(page)
  await fab(page).click()
  await expect(note(page)).toHaveValue('make this bigger please [1] ')
  await expect(note(page)).toBeFocused()
  expect(await note(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([4, 9])
  expect(await draftCaptures(page)).toHaveLength(1)
  await expect(host(page).getByRole('listitem')).toHaveCount(1)
})

test('a screenshot from the closed bar goes where the caret was', async ({ page }) => {
  await setup(page)
  await openWithNote(page, 'the button now')
  await note(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(10, 10))
  await minimise(page)
  await addScreenshot(page)
  await expect(note(page)).toHaveValue('the button [1] now')
})

test('after a client-side route change, the next screenshot gets the next number and the new URL', async ({ page }) => {
  await setup(page)
  await openWithNote(page, 'see ')
  await addScreenshot(page)
  await minimise(page)
  await page.locator('a[data-route="/cart"]').click()
  await expect(page).toHaveURL(/\/cart$/)
  await fab(page).click()
  await addScreenshot(page, '#page-cart')
  const captures = await draftCaptures(page)
  expect(captures.map((c) => c.n)).toEqual([1, 2])
  expect(captures[1]!.url).toMatch(/\/cart$/)
  await expect(note(page)).toHaveValue(/^see \[1\].*\[2\]/)
})

test('the shortcut and nooted.open() open the same draft without starting a new report', async ({ page }) => {
  await setup(page)
  await openWithNote(page, 'keep me')
  const before = await opened(page)
  await minimise(page)
  await page.keyboard.press('Control+Shift+.')
  await expect(note(page)).toHaveValue('keep me')
  await minimise(page)
  await page.evaluate(() => window.nooted?.open())
  await expect(note(page)).toHaveValue('keep me')
  expect(await opened(page)).toBe(before)
})

test('with button: false the bar shows only while there is a draft', async ({ page }) => {
  await page.addInitScript(() => {
    const t = setInterval(() => {
      if (window.nooted) {
        window.nooted.init({ button: false })
        clearInterval(t)
      }
    }, 1)
  })
  await setup(page)
  await expect(dock(page)).toHaveCount(0)
  await page.evaluate(() => window.nooted?.open())
  await note(page).fill('draft')
  await minimise(page)
  await expect(dock(page)).toBeVisible()
  await fab(page).click()
  await note(page).fill('')
  await arrow(page).click()
  await expect(dock(page)).toHaveCount(0)
})
