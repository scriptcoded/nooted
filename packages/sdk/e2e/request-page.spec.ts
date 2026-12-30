import { join } from 'node:path'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { NOOTED_URL, STORAGE_STATE } from './env.ts'
import { signInMember } from './member.ts'
import { addSaid, discussion, MIN, PILE, round1, round2, seedRequest, setLive, started, withDb, type Said, type Seed } from './request-seeds.ts'

// The request page in every situation. SHOTS=<dir> also saves a picture of each.

test.describe.configure({ mode: 'serial' })

let projectId = ''
let context: BrowserContext
const seed = (s: Seed) => seedRequest(projectId, s)

const url = (id: string) => `${NOOTED_URL}/projects/${projectId}/feedback/${id}`
const title = (page: Page) => page.getByTestId('status-title')
const row = (id: string) => withDb((db) => db.prepare('SELECT status FROM feedback_items WHERE id = ?').get(id) as { status: string })
const bodies = (id: string) => withDb((db) => (db.prepare('SELECT body FROM feedback_comments WHERE item_id = ? ORDER BY rowid').all(id) as { body: string }[]).map((r) => r.body))

async function open(id: string, name?: string): Promise<Page> {
  const page = await context.newPage()
  await page.goto(url(id))
  await expect(title(page)).toBeVisible()
  if (name) await shoot(page, name)
  return page
}

/** Light and dark, wide and phone. */
async function shoot(page: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS
  if (!dir) return
  for (const scheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const [size, viewport] of [['wide', { width: 1280, height: 1000 }], ['phone', { width: 390, height: 844 }]] as const) {
      await page.setViewportSize(viewport)
      await page.screenshot({ path: join(dir, `${name}-${scheme}-${size}.png`) })
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 })
}

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ storageState: STORAGE_STATE, baseURL: NOOTED_URL, viewport: { width: 1280, height: 900 } })
  const created = await context.request.post(`${NOOTED_URL}/api/projects`, { data: { name: 'bung' } })
  projectId = ((await created.json()) as { id: string }).id
  seed({ note: 'Play a sound when it’s your turn', said: [{ by: 'agent', text: 'Which sound?', ago: 120 * MIN }], activity: { state: 'waiting' } })
  seed({ note: 'Show who snapped first', status: 'in_progress', history: [started], activity: { state: 'implementing' }, said: [{ by: 'Malcolm', text: 'Go', ago: 4 * MIN }] })
  seed({ note: 'Put an ace on standby', status: 'done', said: [{ by: 'agent', text: 'Released', ago: 1500 * MIN }] })
  seed({ note: 'Make everything green', status: 'dismissed' })
})
test.afterAll(async () => {
  await context?.close()
})

/** A question without options: the field is there for the answer. */
const OPEN: Said = { by: 'agent', text: 'The deck lies on top of the discard pile.', question: 'Should I move the deck aside?', ago: 55 * MIN }

test('a question: the answer is sent before the work starts', async () => {
  const id = seed({ note: PILE, said: [{ ...OPEN, ago: 5 * MIN }], activity: { state: 'waiting' } })
  const page = await open(id, 'question')
  await expect(title(page)).toHaveText('Your turn: answer the agent')
  await expect(page.getByTestId('status-box')).toContainText('Should I move the deck aside')
  await expect(page.getByTestId('approve-button')).toHaveCount(0)
  await expect(page.getByTestId('round')).toHaveCount(0)

  // Without an answer, only sending is refused.
  await page.getByRole('button', { name: 'More ways to send' }).click()
  await expect(page.getByTestId('send-only')).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')

  await page.getByTestId('comment-input').fill('Move the deck aside')
  await expect(page.getByText('Start work sends this answer, and the agent begins.')).toBeVisible()
  await page.getByTestId('start-work-button').click()
  await expect(page.getByTestId('status-label')).toHaveText('In progress')
  await expect(page.getByTestId('status-event')).toHaveText(/pressed Start work at/)
  await expect(page.getByTestId('comment-input')).toHaveValue('')
  expect(bodies(id).at(-1)).toBe('Move the deck aside')
  // The answer belongs to the request, the start to round 1.
  await expect(page.getByTestId('request-section')).toContainText('Move the deck aside')
  await expect(page.getByTestId('round')).toHaveCount(1)
  await page.close()
})

test('an answer can be sent without starting the work', async () => {
  const id = seed({ note: PILE, said: [OPEN], activity: { state: 'waiting' } })
  const page = await open(id)
  await page.getByTestId('comment-input').fill('What would you do?')
  await page.getByRole('button', { name: 'More ways to send' }).click()
  await page.getByTestId('send-only').click()
  await expect(page.getByTestId('request-section')).toContainText('What would you do?')
  expect(row(id).status).toBe('new')
  await page.close()
})

const WHY = 'On narrow screens the deck lies on top of the discard pile, so the top card is half hidden.'
const WHERE = 'How should I stop the deck from covering the discard pile?'
const OPTIONS = [
  { label: 'Move the deck', note: 'Simplest.', recommended: true },
  { label: 'Pile in front' },
]
const asked: Said = { by: 'agent', text: WHY, question: WHERE, options: OPTIONS, ago: 5 * MIN }
const reviewed: Said = { by: 'agent', text: 'Moved the deck.', question: 'Should the card count move too?', options: [{ label: 'Leave the count' }, { label: 'Move it below the pile' }], summary: 'The deck moved.', ago: 5 * MIN }
const options = (page: Page) => page.getByRole('radiogroup', { name: 'Your answer to the agent' })
const option = (page: Page, name: string) => options(page).getByRole('radio', { name })
const field = (page: Page) => page.getByTestId('comment-input')
const review: Seed = { note: PILE, status: 'in_progress', history: [started], said: [...discussion, reviewed], activity: { state: 'waiting' }, preview: 'ready' }

test('the box shows the question and its options, never a piece of the reply', async () => {
  for (const [name, s, heading] of [
    ['options-question', { note: PILE, said: [asked], activity: { state: 'waiting' } }, 'Your turn: answer the agent'],
    ['options-review', review, 'Your turn: try round 1'],
    // An agent that reports nothing, and one whose note the runner follows up.
    ['options-start', { note: PILE, said: [asked, { by: 'agent', text: 'Ready for your review.', ago: MIN, label: 'Nooted runner' }] }, 'Your turn: answer the agent'],
    ['options-idle', { note: PILE, status: 'in_progress', said: [asked] }, 'In progress'],
  ] as const) {
    const id = seed(s)
    const page = await open(id, name)
    const said = s.said.find((c) => c.by === 'agent' && 'question' in c) as Said
    await expect(title(page)).toHaveText(heading)
    const box = page.getByTestId('status-box')
    await expect(box).toContainText(said.question!)
    await expect(box).not.toContainText(said.text)
    await expect(options(page).getByRole('radio')).toHaveCount(said.options!.length + 1)
    for (const radio of await options(page).getByRole('radio').all()) await expect(radio).not.toBeChecked()
    await expect(field(page)).toHaveCount(0)
    // Asked in the box, so its message leaves the question out.
    await expect(page.getByTestId('thread')).toContainText(said.text)
    await expect(page.getByTestId('thread')).not.toContainText(said.question!)
    await page.close()
  }
})

test('a reply without a question offers to start, with the plan in one line', async () => {
  const plan = seed({ note: PILE, said: [{ by: 'agent', text: 'A long explanation of the plan.', summary: 'Moves the deck to the side.', ago: 5 * MIN }], activity: { state: 'waiting' } })
  const page = await open(plan, 'reply-plan')
  await expect(title(page)).toHaveText('Your turn: start work, or comment')
  await expect(page.getByTestId('status-box')).toContainText('Moves the deck to the side.')
  await expect(page.getByTestId('status-box')).not.toContainText('long explanation')
  await page.close()

  // A reply from before the fields.
  const old = seed({ note: PILE, said: [{ by: 'agent', text: 'Should I move the deck aside? I would.', ago: 5 * MIN, label: 'Nooted runner' }], activity: { state: 'waiting' } })
  const before = await open(old, 'reply-old')
  await expect(before.getByTestId('status-box')).toContainText('The agent replied.')
  await expect(before.getByTestId('status-box')).not.toContainText('move the deck')
  await expect(before.getByTestId('thread')).toContainText('Should I move the deck aside? I would.')
  await expect(before.getByTestId('thread')).toContainText('Claude Code')
  await expect(before.locator('main')).not.toContainText('Nooted runner')
  await before.close()
})

test('no options while the agent works, when the runner is silent, on needing attention, or after a reply', async () => {
  const running: Seed = { note: PILE, status: 'in_progress', history: [started], said: [asked] }
  for (const s of [
    { ...running, activity: { state: 'implementing' } },
    { ...running, activity: { state: 'waiting', seenAgo: 3 * MIN } },
    { ...running, activity: { state: 'needs_attention', detail: 'The preview did not start' } },
    // No start recorded, so the reply does not fold the question away into an earlier round.
    { ...running, history: [], activity: { state: 'waiting' }, said: [asked, { by: 'Josef', text: 'Move it', ago: MIN }] },
  ] satisfies Seed[]) {
    const page = await open(seed(s))
    await expect(field(page)).toBeVisible()
    await expect(options(page)).toHaveCount(0)
    // The question has moved into the thread.
    await expect(page.getByTestId('comment-question')).toHaveText(WHERE)
    await page.close()
  }
})

test('choosing sends nothing, also from the keyboard, and own words opens the field', async () => {
  const id = seed({ note: PILE, said: [asked], activity: { state: 'waiting' } })
  const page = await open(id)
  const [move, pile, own] = [option(page, 'Move the deck'), option(page, 'Pile in front'), option(page, 'Answer in your own words…')]
  await move.check()
  await expect(page.getByText('Start work sends the selected answer, and the agent begins.')).toBeVisible()
  await shoot(page, 'options-selected')
  await move.press('ArrowDown')
  await expect(pile).toBeChecked()
  await expect(move).not.toBeChecked()
  // The arrow keys pass through the last one without being caught by its field.
  await pile.press('ArrowDown')
  await expect(own).toBeChecked()
  await expect(own).toBeFocused()
  await own.press('ArrowUp')
  await expect(pile).toBeChecked()
  await page.getByText('Answer in your own words…').click()
  await expect(field(page)).toBeFocused()
  await field(page).fill('Neither')
  await shoot(page, 'options-own')
  // Another choice hides the field and keeps what was written.
  await move.check()
  await expect(field(page)).toHaveCount(0)
  await own.check()
  await expect(field(page)).toHaveValue('Neither')
  expect(bodies(id)).toEqual([PILE, WHY])
  expect(row(id).status).toBe('new')
  await page.close()
})

test('Start work sends the selected answer and starts', async () => {
  const id = seed({ note: PILE, said: [asked], activity: { state: 'waiting' } })
  const page = await open(id)
  await option(page, 'Move the deck').check()
  await page.getByTestId('start-work-button').click()
  await expect(page.getByTestId('status-label')).toHaveText('In progress')
  expect(bodies(id)).toEqual([PILE, WHY, 'Move the deck'])
  // The question and the chosen answer are now in the thread.
  await expect(page.getByTestId('request-section')).toContainText('Move the deck')
  await expect(page.getByTestId('comment-question')).toHaveText(WHERE)
  await expect(options(page)).toHaveCount(0)
  await page.close()
})

test('an answer in own words can be sent without starting', async () => {
  const id = seed({ note: PILE, said: [asked], activity: { state: 'waiting' } })
  const page = await open(id)
  await page.getByRole('button', { name: 'More ways to send' }).click()
  await expect(page.getByTestId('send-only')).toContainText('Choose or write an answer first')
  await page.keyboard.press('Escape')
  await option(page, 'Answer in your own words…').check()
  await field(page).fill('Make both smaller')
  await page.getByRole('button', { name: 'More ways to send' }).click()
  await page.getByTestId('send-only').click()
  await expect(options(page)).toHaveCount(0)
  expect(bodies(id).slice(2)).toEqual(['Make both smaller'])
  expect(row(id).status).toBe('new')
  await page.close()
})

test('in a review the chosen option can be sent with Comment, and approves nothing', async () => {
  const id = seed({ ...review, said: [{ ...reviewed, options: [{ label: 'Approve and merge' }, { label: 'Not yet' }] }] })
  const page = await open(id)
  await expect(page.getByTestId('comment-submit')).toHaveAttribute('aria-disabled', 'true')
  await option(page, 'Approve and merge').check()
  await page.getByTestId('comment-submit').click()
  await expect(options(page)).toHaveCount(0)
  expect(bodies(id).slice(2)).toEqual(['Approve and merge'])
  expect(row(id).status).toBe('in_progress')
  await expect(page.getByTestId('approve-button')).toBeEnabled()
  await page.close()
})

test('when sending fails, the choice and the text are kept', async () => {
  const id = seed(review)
  const page = await open(id)
  await page.route('**/comments', (r) => r.abort())
  await option(page, 'Answer in your own words…').check()
  await field(page).fill('for now')
  await page.getByTestId('comment-submit').click()
  await expect(page.getByTestId('status-box').getByRole('alert')).toBeVisible()
  await expect(option(page, 'Answer in your own words…')).toBeChecked()
  await expect(field(page)).toHaveValue('for now')
  await shoot(page, 'options-failed')
  await page.close()
})

test('a choice is dropped when the question is replaced or somebody else replies', async () => {
  for (const next of [
    { by: 'agent', text: 'Another thing.', question: 'How big?', options: [{ label: 'Leave the count' }, { label: 'Bigger' }], ago: 0 },
    { by: 'Josef', text: 'Move it, please', ago: 0 },
  ] satisfies Said[]) {
    const id = seed(review)
    const page = await open(id)
    await option(page, 'Leave the count').check()
    addSaid(id, next)
    if (next.options) {
      await expect(options(page)).toContainText('Bigger', { timeout: 15_000 })
      // Even an option with the same words is not selected in the new question.
      for (const radio of await options(page).getByRole('radio').all()) await expect(radio).not.toBeChecked()
    } else await expect(options(page)).toHaveCount(0, { timeout: 15_000 })
    await page.close()
  }
})

test('the agent’s title is the heading and the sidebar row, and search finds it', async () => {
  const id = seed({ note: PILE, title: 'Uncover the discard pile', said: [asked] })
  const page = await open(id)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Uncover the discard pile')
  const side = page.getByRole('complementary', { name: 'Request list' })
  await expect(side.locator('[aria-current=page]')).toContainText('Uncover the discard pile')
  await side.getByRole('searchbox').fill('uncover')
  await expect(side.getByRole('link', { name: /Uncover the discard pile/ })).toBeVisible()
  await page.close()
})

// What the two "A long reply" frames of the design show.
const LONG: Seed = {
  note: 'In the real game you can snap at any time. This really bothered me this round: I played a 7, looked at my card, saw a 7 and couldn’t snap it. What if we keep the snap timer, but add the ability to snap at any point?\n\nAlso, most of the pop-up texts are too long. And when I choose a player, I want their cards to get larger, because it’s hard to aim at the right card on mobile.',
  title: 'Let players snap at any time',
  said: [
    {
      by: 'agent',
      ago: 5 * MIN,
      summary: 'Snapping stays open after the timer, with shorter texts and larger cards.',
      question: 'How long should a late snap be possible?',
      options: [
        { label: 'Until the discard pile changes', note: 'Closest to the real game, and you always match the card you can see.', recommended: true },
        { label: 'Only until the next player draws', note: 'Calmer, but gives you only a moment.' },
      ],
      text: `Yes, it’s possible. Your 7 couldn’t be snapped because the timer had already run out when you looked at it, and right now snapping stops completely at that point. Here is what I would do:

## Snap at any time

- The timer stays as it is: abilities still wait for it, and the fastest snap wins.
- When it runs out, you can still snap a card that matches the top of the discard pile.
- A wrong card still costs a penalty card, the caller’s cards are locked, and Aces still protect.
- After the timer, tapping a card asks “Snap it?” first, so a stray tap doesn’t cost you a penalty.

## Shorter texts

- “Swap one of your cards with someone else’s, unseen” becomes “Blind swap: pick two cards”
- “Your turn: take a card from either pile” becomes “Your turn: draw or take”

## Larger cards when you choose a player

When you look at or swap a card, their cards cover the piles and use the space down to your own cards. While the snap timer runs, the discard pile stays visible.`,
    },
  ],
  activity: { state: 'waiting' },
}

test('a long reply, with one question: formatted and in full', async () => {
  const id = seed(LONG)
  const page = await open(id, 'long')
  const reply = page.getByTestId('comment').filter({ hasText: 'Yes, it’s possible' })
  await expect(reply.getByRole('heading', { name: 'Snap at any time' })).toBeVisible()
  await expect(reply.getByRole('listitem')).toHaveCount(6)
  await expect(reply).not.toContainText('##')
  await expect(page.getByTestId('show-all')).toHaveCount(0)
  // The whole page, as the frames show it.
  const dir = process.env.SHOTS
  if (dir) {
    for (const [name, scheme, width] of [['frame-desk-dark', 'dark', 1280], ['frame-desk-light', 'light', 1280], ['frame-phone-light', 'light', 390], ['frame-phone-dark', 'dark', 390]] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true })
    }
  }
  await page.close()
})

test('older messages over 12 lines are cut, with Show all', async () => {
  const lines = (word: string) => Array.from({ length: 30 }, (_, i) => `${word} line ${i + 1}`).join('\n')
  const id = seed({ note: lines('Request'), said: [{ by: 'agent', text: lines('Old'), ago: 30 * MIN }, { by: 'Malcolm', text: 'Go on', ago: 20 * MIN }, { by: 'agent', text: lines('New'), ago: 10 * MIN }] })
  const page = await open(id, 'cut')
  const message = (word: string) => page.getByTestId('comment').filter({ hasText: `${word} line 1` })
  const height = async (word: string) => (await message(word).getByTestId('message-body').boundingBox())!.height
  // The newest reply is whole; the older one and the request are not.
  await expect(message('New').getByTestId('show-all')).toHaveCount(0)
  expect(await height('New')).toBeGreaterThan(600)
  for (const word of ['Old', 'Request']) {
    await expect(message(word).getByTestId('show-all')).toBeVisible()
    expect(await height(word)).toBeLessThan(300)
  }
  await message('Old').getByTestId('show-all').click()
  await expect(message('Old').getByTestId('show-all')).toHaveCount(0)
  expect(await height('Old')).toBeGreaterThan(600)
  await page.close()
})

test('hostile text in a reply, a question, a title or a comment stays text', async () => {
  const evil = [
    '<script>window.__pwned = 1</script>',
    '<img src=x onerror="window.__pwned = 2">',
    '<iframe srcdoc="<script>parent.__pwned = 3</script>"></iframe>',
    '[click me](javascript:window.__pwned=4)',
    '[entity](&#106;avascript:window.__pwned=5)',
    '[ref][r]',
    '![track](https://tracker.example/p.png)',
    '<a href="javascript:window.__pwned=6">raw link</a>',
    '[data](data:text/html,<script>alert(1)</script>)',
    '[safe](https://example.com/ok)',
    '[r]: javascript:window.__pwned=7',
    // Apart, or one line of HTML would take the rest with it and nothing would be read as Markdown.
  ].join('\n\n')
  const markup = '<img src=x onerror="window.__pwned = 8">'
  const id = seed({
    note: evil,
    title: markup,
    said: [{ by: 'agent', text: evil, question: markup, options: [{ label: markup }, { label: '**b**', note: markup }], ago: 5 * MIN }, { by: 'Josef', text: evil, ago: MIN, report: true }],
  })
  const fetched: string[] = []
  const page = await context.newPage()
  page.on('request', (r) => fetched.push(r.url()))
  page.on('dialog', (d) => {
    throw new Error(`dialog: ${d.message()}`)
  })
  await page.goto(url(id))
  const thread = page.getByTestId('thread')
  await expect(thread).toContainText('<script>window.__pwned = 1</script>')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(markup)
  await expect(thread.locator('script, iframe, img, style, form')).toHaveCount(0)
  const links = await page.locator('main a').evaluateAll((all) => all.map((a) => a.getAttribute('href')!))
  expect(links.filter((h) => !/^(https?:|mailto:|\/|#)/.test(h))).toEqual([])
  expect(links).toContain('https://example.com/ok')
  for (const name of ['click me', 'entity', 'raw link', 'data']) await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0)
  await thread.getByText('click me').first().click()
  expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined()
  expect(fetched.filter((u) => /tracker\.example|\/x$/.test(u))).toEqual([])
  await page.close()
})

test('the sidebar stays at window height while the page scrolls, and scrolls by itself', async () => {
  for (let i = 0; i < 30; i++) seed({ note: `Filler request number ${i}`, ago: 200 * MIN })
  const id = seed({ ...LONG, said: [...LONG.said!, ...LONG.said!] })
  const page = await open(id)
  await page.setViewportSize({ width: 1280, height: 600 })
  const side = page.getByRole('complementary', { name: 'Request list' })
  await expect(side.getByRole('link', { name: /Filler request number 29/ })).toBeAttached()
  await page.mouse.move(800, 300)
  await page.mouse.wheel(0, 20_000)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300)
  const box = (await side.boundingBox())!
  expect([Math.abs(box.y) < 1, box.height]).toEqual([true, 600])
  const before = await page.evaluate(() => scrollY)
  await side.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  expect(await side.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await expect(side.getByRole('button', { name: /^Account:/ })).toBeInViewport()
  expect(await page.evaluate(() => scrollY)).toBe(before)
  await page.close()
})

test('the status is not a menu: withdraw, mark done, dismiss and reopen are behind "…"', async () => {
  const id = seed({ note: PILE, status: 'in_progress', history: [started], said: round1, preview: 'ready' })
  const page = await open(id)
  const status = page.getByTestId('status-label')
  const menu = async (item: string) => {
    await page.getByTestId('request-menu').click()
    await page.getByRole('menuitem', { name: item }).click()
  }
  await page.getByTestId('approve-button').click()
  await expect(status).toHaveText('Approved')
  await page.getByTestId('request-menu').click()
  await expect(page.getByRole('menuitem', { name: 'Withdraw approval' })).toBeVisible()
  // Base UI takes Escape once the menu has the focus.
  await expect(page.getByRole('menu')).toBeFocused()
  await shoot(page, 'menu-approved')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await menu('Withdraw approval')
  await expect(status).toHaveText('In progress')
  await expect(page.getByTestId('thread')).toContainText(/withdrew the approval at/)

  await menu('Dismiss request')
  await expect(title(page)).toHaveText('Dismissed')
  await expect(page.getByTestId('request-menu')).toHaveCount(0)
  await shoot(page, 'dismissed')
  await page.getByTestId('reopen-button').click()
  await expect(status).toHaveText('In progress')

  await menu('Mark as done')
  await expect(status).toHaveText('Done')
  await page.getByTestId('request-menu').click()
  await expect(page.getByRole('menuitem')).toHaveCount(1)
  await page.getByRole('menuitem', { name: 'Reopen' }).click()
  await expect(status).toHaveText('In progress')

  // A request that was New when it was dismissed is New again.
  const fresh = seed({ note: PILE })
  await page.goto(url(fresh))
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await menu('Dismiss request')
  await page.getByTestId('reopen-button').click()
  await expect(status).toHaveText('New')
  await page.close()
})

test('working: Approve says why it can’t be pressed, and nothing asks for a person', async () => {
  const id = seed({ note: PILE, status: 'in_progress', history: [started], said: [...discussion, ...round1, { ...round2[0]!, ago: 4 * MIN }], activity: { state: 'implementing', detail: 'Making the change', ago: 192_000 }, preview: 'ready' })
  const page = await open(id, 'working')
  await expect(title(page)).toHaveText('The agent is making the change')
  await expect(page.getByTestId('status-box')).toContainText(/Round 2, running for 3 min \d+ s/)
  const approve = page.getByTestId('approve-button')
  await expect(approve).toHaveAttribute('aria-disabled', 'true')
  await expect(approve).toHaveAccessibleDescription(/You can approve when the agent is done/)
  await approve.click({ force: true })
  expect(row(id).status).toBe('in_progress')
  await page.close()
})

test('review: rounds newest first, the preview opens, approving is recorded', async () => {
  const id = seed({ note: PILE, status: 'in_progress', history: [started], said: [...discussion, ...round1, ...round2], activity: { state: 'waiting', ago: 12 * MIN }, preview: 'ready' })
  const page = await open(id, 'review')
  await expect(title(page)).toHaveText('Your turn: try round 2')
  await expect(page.getByTestId('status-box')).toContainText('The count now sits below the pile')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Make the discard pile easier to see on small phones')
  await expect(page.getByTestId('facts')).toContainText('Preview running')

  await expect(page.getByTestId('round').getByTestId('comment')).toHaveCount(2)
  await expect(page.getByTestId('round')).toContainText(/Josef\s*from the preview/)
  const older = page.getByTestId('older-round')
  await expect(older).toHaveCount(1)
  await expect(older).toContainText('Moved the deck, made the top card larger')
  await expect(older.getByTestId('comment')).toHaveCount(0)
  await older.getByText('Round 1', { exact: true }).click()
  await expect(older.getByTestId('comment')).toHaveCount(1)

  await context.route('https://preview.example.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>preview</h1>' }))
  const [tab] = await Promise.all([context.waitForEvent('page'), page.getByTestId('open-preview').click()])
  await tab.waitForURL(/^https:\/\/preview\.example\.com\/#nooted=nt_/)
  expect(await tab.evaluate(() => window.opener)).toBeNull()
  await tab.close()

  await page.getByTestId('approve-button').click()
  await expect(page.getByTestId('status-label')).toHaveText('Approved')
  await expect(page.getByTestId('round')).toContainText(/approved round 2 at/)
  await expect(page.getByTestId('approve-button')).toHaveCount(0)
  await page.close()
})

test('a click anywhere in the box focuses the field, but not on its buttons or while selecting text', async () => {
  const id = seed({ note: PILE, status: 'in_progress', history: [started], said: [...discussion, ...round1], activity: { state: 'needs_attention', detail: 'The preview did not start' }, preview: 'unreachable' })
  const page = await open(id)
  const field = page.getByTestId('comment-input')
  const box = page.getByTestId('status-box')
  const { width, height } = (await box.boundingBox())!
  // The title, the padding, and the space between the buttons.
  for (const position of [{ x: 80, y: 25 }, { x: width - 5, y: height / 2 }, { x: width / 2, y: height - 25 }]) {
    await field.blur()
    await box.click({ position })
    await expect(field).toBeFocused()
  }
  await field.blur()
  await title(page).dblclick()
  expect(await page.evaluate(() => getSelection()!.toString())).not.toBe('')
  await field.blur()
  await page.getByRole('button', { name: 'More choices' }).click()
  await expect(page.getByTestId('approve-regardless')).toBeVisible()
  await expect(field).not.toBeFocused()

  // With the menu open, one click in the box closes it and focuses the field; Escape goes back to the menu's button.
  const at = (await box.boundingBox())!
  for (const [x, y] of [[80, 25], [at.width / 2, at.height - 25]] as const) {
    await page.mouse.click(at.x + x, at.y + y)
    await expect(page.getByTestId('approve-regardless')).toBeHidden()
    await page.waitForTimeout(300) // the menu may still move the focus after it closed
    await expect(field).toBeFocused()
    await page.keyboard.type('a')
    await expect(field).toHaveValue(/a$/)
    await page.getByRole('button', { name: 'More choices' }).click()
    await expect(page.getByTestId('approve-regardless')).toBeVisible()
  }
  await page.mouse.click(at.x + 80, (await field.boundingBox())!.y + 10) // the field itself
  await page.waitForTimeout(300)
  await expect(field).toBeFocused()
  await page.getByRole('button', { name: 'More choices' }).click()
  await expect(page.getByTestId('approve-regardless')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'More choices' })).toBeFocused()
  await page.getByTestId('request-menu').click()
  await expect(page.getByRole('menuitem').first()).toBeVisible()
  await page.mouse.click(at.x + 5, at.y + at.height / 2) // left of the menu
  await expect(page.getByRole('menuitem')).toHaveCount(0)
  await page.waitForTimeout(300)
  await expect(field).toBeFocused()
  await page.close()
})

test('a withdrawn approval is explained in the thread', async () => {
  const id = seed({
    note: PILE,
    status: 'in_progress',
    said: round1,
    history: [started, { from: 'in_progress', to: 'approved', by: 'Malcolm', ago: 41 * MIN }, { from: 'approved', to: 'in_progress', by: 'Claude Code', kind: 'agent', ago: 40 * MIN }],
    activity: { state: 'waiting' },
    preview: 'ready',
  })
  const page = await open(id)
  await expect(page.getByTestId('round')).toContainText('The approval was withdrawn')
  await expect(page.getByTestId('approve-button')).toBeEnabled()
  await page.close()
})

test('needs attention: try again is a comment, and approving regardless is in the menu', async () => {
  const s: Seed = { note: PILE, status: 'in_progress', history: [started], said: [...discussion, ...round1], activity: { state: 'needs_attention', detail: 'The preview did not start' }, preview: 'unreachable' }
  const id = seed(s)
  const page = await open(id, 'attention')
  await expect(title(page)).toHaveText('Needs attention: the preview did not start')
  await expect(page.getByTestId('approve-button')).toHaveCount(0)
  await page.getByTestId('retry-button').click()
  await expect(page.getByTestId('thread')).toContainText('Try again.')

  await page.getByRole('button', { name: 'More choices' }).click()
  await page.getByTestId('approve-regardless').click()
  await expect(page.getByTestId('thread')).toContainText(/approved round 2 without a preview at/)
  await page.close()
})

test('a silent runner is said to be silent, without a spinner', async () => {
  const id = seed({ note: PILE, status: 'in_progress', history: [started], said: discussion, activity: { state: 'implementing', seenAgo: 3 * MIN } })
  const page = await open(id, 'offline')
  await expect(title(page)).toHaveText('Runner not responding')
  await expect(page.getByTestId('status-box')).toContainText('Last seen 3m ago')
  await expect(page.getByTestId('status-box').locator('.motion-safe\\:animate-spin')).toHaveCount(0)
  await page.close()
})

test('done says no more than is known', async () => {
  const id = seed({ note: PILE, status: 'done', history: [started, { from: 'in_progress', to: 'approved', by: 'Malcolm', ago: 15 * MIN }, { from: 'approved', to: 'done', by: 'Claude Code', kind: 'agent', ago: 10 * MIN }], said: [...discussion, ...round1, ...round2], preview: 'ready' })
  const page = await open(id, 'done')
  await expect(title(page)).toHaveText('Merged')
  await expect(page.locator('main')).not.toContainText(/on dev|production/i)
  await expect(page.getByTestId('open-preview')).toHaveCount(0)
  await page.close()
})

test('a request without recorded status changes shows one conversation', async () => {
  const id = seed({ note: PILE, status: 'in_progress', said: [...discussion, ...round1], activity: { state: 'waiting' }, preview: 'ready' })
  const page = await open(id)
  await expect(title(page)).toHaveText('Your turn: try the change')
  await expect(page.getByTestId('round')).toHaveCount(0)
  await expect(page.getByTestId('request-section').getByTestId('comment')).toHaveCount(4)
  await page.close()
})

test('the sidebar groups by what needs you, and search finds dismissed requests', async () => {
  const id = seed({ note: PILE, said: [discussion[0]!], activity: { state: 'waiting' } })
  const page = await open(id)
  const side = page.getByRole('complementary', { name: 'Request list' })
  await expect(side.getByRole('region', { name: 'Needs you' })).toContainText('Play a sound when it’s your turn')
  await expect(side.getByRole('region', { name: 'Agent working' })).toContainText('Show who snapped first')
  await expect(side.getByRole('region', { name: 'Done' })).toContainText('Put an ace on standby')
  await expect(side).not.toContainText('Make everything green')
  await expect(side.locator('[aria-current=page]')).toHaveCount(1)
  await side.getByRole('searchbox').fill('green')
  await expect(side.getByRole('link', { name: /Make everything green/ })).toBeVisible()
  await expect(side.getByRole('link', { name: 'Project settings' })).toBeVisible()

  // Unsent text is kept while another request is looked at.
  await page.getByTestId('comment-input').fill('half a thought')
  await side.getByRole('link', { name: /Make everything green/ }).click()
  await expect(title(page)).toHaveText('Dismissed')
  await page.getByTestId('write-comment').click()
  await expect(page.getByTestId('comment-input')).toBeFocused()
  await expect(page.getByTestId('comment-input')).toHaveValue('')
  await page.goBack()
  await expect(page.getByTestId('comment-input')).toHaveValue('half a thought')
  await page.close()
})

test('on a phone the list is behind a button that says how many need you, and nothing scrolls sideways', async () => {
  const id = seed({ note: `${PILE} ${'supercalifragilistic'.repeat(12)}`, said: [discussion[0]!], activity: { state: 'waiting' } })
  const page = await open(id)
  await page.setViewportSize({ width: 360, height: 740 })
  await expect(page.getByRole('complementary', { name: 'Request list' })).toBeHidden()
  const button = page.getByTestId('open-request-list')
  await expect(button).toHaveAccessibleName(/^Open the request list\. \d+ needs? you$/)
  await button.click()
  const drawer = page.getByRole('dialog', { name: 'Requests' })
  await expect(drawer.getByRole('region', { name: 'Needs you' })).toBeVisible()
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'phone-list.png') })
  await drawer.getByRole('link', { name: /Show who snapped first/ }).click()
  await expect(drawer).toBeHidden()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Show who snapped first')
  await page.goto(url(id))
  await expect(title(page)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  await page.close()
})

test('the old screens keep their look: Material UI’s styles are there and the new ones don’t reach them', async () => {
  const page = await context.newPage()
  await page.goto(`${NOOTED_URL}/projects/${projectId}`)
  await expect(page.getByTestId('feedback-row').first()).toBeVisible()
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Roboto')
  await page.getByTestId('feedback-row').filter({ hasText: 'Put an ace' }).getByRole('link').first().click()
  await expect(title(page)).toHaveText('Done')
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('h1')!).fontFamily)).toContain('Inter')
  await page.goBack()
  await expect(page.getByTestId('feedback-row').first()).toBeVisible()
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Roboto')
  await page.close()
})

const heldRound: Seed = {
  note: PILE,
  status: 'in_progress',
  history: [started],
  said: [...discussion, ...round1, { ...round2[0]!, ago: 4 * MIN }],
  activity: { state: 'held', reason: 'weekly', until: 26 * 60 * MIN },
  preview: 'ready',
}

test('a held round says when and why, waits in its own group, and an admin can run it anyway', async () => {
  const id = seed(heldRound)
  const page = await open(id, 'held')
  await expect(title(page)).toHaveText(/^Waiting until (tomorrow|\w+day), around \d\d:00$/)
  const box = page.getByTestId('status-box')
  await expect(box).toContainText('Round 2 starts by itself then. The agent has a weekly limit, and a lot of it is already used, so new work is being spread out. You can still comment.')
  await expect(box).not.toContainText(/%|pace/)
  await expect(page.getByTestId('comment-input')).toBeVisible()
  await expect(page.getByTestId('open-preview')).toBeVisible()
  await expect(page.getByTestId('approve-button')).toBeEnabled()
  await expect(page.getByRole('complementary', { name: 'Request list' }).getByRole('region', { name: 'Waiting' }).locator('[aria-current=page]')).toBeVisible()

  // Three buttons don't fit beside each other on a narrow phone.
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 800 })
    const box = (await page.getByTestId('status-box').boundingBox())!
    for (const button of ['run-anyway', 'approve-button', 'open-preview']) {
      const at = (await page.getByTestId(button).boundingBox())!
      expect(at.x).toBeGreaterThanOrEqual(box.x)
      expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width)
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 })

  await page.getByTestId('run-anyway').click()
  await expect(title(page)).toHaveText('Starting now')
  await expect(page.getByTestId('run-anyway')).toBeDisabled()
  await shoot(page, 'held-run-anyway')
  await page.close()
})

test('a held reply still offers Start work, and nothing to approve', async () => {
  const id = seed({ note: PILE, said: [{ by: 'Josef', text: 'And on a tablet?', ago: MIN }], activity: { state: 'held', reason: 'five_hour', until: 90 * MIN } })
  const page = await open(id, 'held-reply')
  await expect(title(page)).toHaveText(/^Waiting until (tomorrow, )?around \d\d:\d\d$/)
  await expect(page.getByTestId('status-box')).toContainText('The agent replies by itself then. The agent has a limit that resets every few hours')
  await expect(page.getByTestId('start-work-button')).toBeVisible()
  await expect(page.getByTestId('approve-button')).toHaveCount(0)
  await page.close()
})

test('a member gets no Run anyway, is refused by the server, and can approve the round before', async ({ browser }) => {
  const member = await signInMember(browser, projectId)
  const id = seed(heldRound)
  const page = await member.newPage()
  await page.goto(url(id))
  await expect(title(page)).toHaveText(/^Waiting until/)
  await shoot(page, 'held-member')
  await expect(page.getByTestId('run-anyway')).toHaveCount(0)
  expect((await member.request.post(`${NOOTED_URL}/api/projects/${projectId}/feedback/${id}/run-anyway`)).status()).toBe(403)
  await page.getByTestId('approve-button').click()
  await expect(page.getByTestId('status-label')).toHaveText('Approved')
  await expect(title(page)).toHaveText('Approved')
  await member.close()
})

test('pausing: an admin pauses and resumes all agent work, and a member sees by whom, without a button', async ({ browser }) => {
  const id = seed({ ...heldRound, activity: { state: 'held', reason: 'paused' } })
  const member = await signInMember(browser, projectId)
  const setPause = (who: BrowserContext, paused: boolean) => who.request.put(`${NOOTED_URL}/api/agent`, { data: { paused } })
  try {
    const page = await open(id)
    const side = page.getByRole('complementary', { name: 'Request list' })
    await expect(side.getByTestId('pause-notice')).toHaveCount(0)
    await side.getByRole('button', { name: 'Pause agent work' }).click()
    const by = ((await (await context.request.get(`${NOOTED_URL}/api/agent`)).json()) as { paused: { by: string } }).paused.by
    await expect(side.getByTestId('pause-notice')).toHaveText(`Agent work is paused by ${by}`)
    await expect(side.getByTestId('pause-notice').locator('svg')).toBeVisible()
    await expect(side.getByRole('button', { name: 'Resume agent work' })).toBeVisible()
    await expect(title(page)).toHaveText('Paused')
    await expect(page.getByTestId('status-box')).toContainText('Agent work is paused. Round 2 starts when an admin resumes. You can still comment.')
    await expect(page.getByTestId('run-anyway')).toHaveCount(0)
    await expect(side.getByRole('region', { name: 'Waiting' }).locator('[aria-current=page]')).toBeVisible()
    await shoot(page, 'paused-admin')

    const theirs = await member.newPage()
    await theirs.goto(url(id))
    const their = theirs.getByRole('complementary', { name: 'Request list' })
    await expect(their.getByTestId('pause-notice')).toHaveText(`Agent work is paused by ${by}`)
    await expect(theirs.getByTestId('pause-button')).toHaveCount(0)
    await expect(title(theirs)).toHaveText('Paused')
    expect((await setPause(member, false)).status()).toBe(403)
    await shoot(theirs, 'paused-member')
    // On a narrow screen it is said without opening the list.
    await theirs.setViewportSize({ width: 390, height: 844 })
    await expect(theirs.getByTestId('pause-notice-narrow')).toBeVisible()
    await expect(theirs.getByTestId('pause-notice-narrow')).toContainText(`Agent work is paused by ${by}`)
    expect(await theirs.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)

    // The older pages have it in the top bar.
    await theirs.goto(`${NOOTED_URL}/projects/${projectId}`)
    await expect(theirs.getByTestId('pause-notice')).toContainText(by)
    await expect(theirs.getByTestId('pause-button')).toHaveCount(0)
    await shoot(theirs, 'paused-old-member')
    await page.goto(`${NOOTED_URL}/projects/${projectId}`)
    await expect(page.getByTestId('pause-notice')).toContainText(by)
    await expect(page.getByRole('columnheader', { name: 'Note' })).toBeVisible()
    await shoot(page, 'paused-old-admin')
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    await page.getByRole('button', { name: 'Resume agent work' }).click()
    await expect(page.getByTestId('pause-notice')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Pause agent work' })).toBeVisible()
    await page.close()
  } finally {
    await setPause(context, false)
    await member.close()
  }
})

test('a released request shows where it is live, and follows along without a reload', async () => {
  // Two waits for the console to look again, 15 s apart.
  test.setTimeout(90_000)
  const history = [started, { from: 'in_progress', to: 'approved', by: 'Malcolm', ago: 15 * MIN }, { from: 'approved', to: 'done', by: 'Claude Code', kind: 'agent' as const, ago: 10 * MIN }]
  const released = (note: string, deployment: Seed['deployment']) => seed({ note, status: 'done', history, said: [...discussion, ...round1], deployment })
  const dev = released('Show the discard pile on dev', { release: 'github_release', devLive: true })
  const prod = released('Count the cards in production', { release: 'github_release', devLive: true, productionLive: true })
  const page = await open(dev, 'dev-only')
  const group = (name: string) => page.getByRole('region', { name, exact: true })
  await expect(title(page)).toHaveText('Merged and live on dev')
  await expect(group('On dev only')).toContainText('Show the discard pile on dev')
  await expect(group('In production')).toContainText('Count the cards in production')

  setLive(dev, { devLive: true, productionLive: true })
  await expect(title(page)).toHaveText('Live in production', { timeout: 25_000 })
  await expect(group('In production')).toContainText('Show the discard pile on dev', { timeout: 25_000 })
  await expect(group('On dev only')).toHaveCount(0)

  await page.goto(url(prod))
  await expect(title(page)).toHaveText('Live in production')
  await shoot(page, 'production')
  // A rollback.
  setLive(prod, { devLive: true, productionLive: false })
  await expect(title(page)).toHaveText('Merged and live on dev', { timeout: 25_000 })
  await expect(group('On dev only')).toContainText('Count the cards in production', { timeout: 25_000 })
  setLive(prod, { devLive: true, productionLive: true })

  // The two groups, which are further down the list than a picture of the page reaches.
  const dir = process.env.SHOTS
  if (dir) {
    setLive(dev, { devLive: true, productionLive: false })
    await page.reload()
    for (const scheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      for (const [size, viewport] of [['wide', { width: 1280, height: 1000 }], ['phone', { width: 390, height: 844 }]] as const) {
        await page.setViewportSize(viewport)
        if (size === 'phone') await page.getByTestId('open-request-list').click()
        await group('In production').scrollIntoViewIfNeeded()
        await expect(group('On dev only')).toBeVisible()
        await page.screenshot({ path: join(dir, `groups-${scheme}-${size}.png`) })
        if (size === 'phone') await page.keyboard.press('Escape')
      }
    }
  }
  await page.close()
})

// The smallest PNG the server takes for one, and the browser can draw.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpMIQAAAABJRU5ErkJggg==', 'base64')
const image = (name: string, over: { mimeType?: string; buffer?: Buffer } = {}) => ({ name, mimeType: 'image/png', buffer: PNG, ...over })
const attach = (page: Page, ...files: ReturnType<typeof image>[]) => page.getByTestId('attach-input').setInputFiles(files)
const toSend = (page: Page) => page.getByRole('list', { name: 'Images to send' }).getByRole('img')

test('images are added with +, shown before sending, and sent with the comment', async () => {
  const id = seed(review)
  const page = await open(id)
  await expect(page.getByRole('button', { name: 'Add an image' })).toBeVisible()
  await attach(page, image('one.png'), image('two.png'))
  await expect(toSend(page)).toHaveCount(2)
  await shoot(page, 'images-chosen')
  await page.getByRole('button', { name: 'Remove one.png' }).click()
  await expect(toSend(page)).toHaveCount(1)
  // Images alone can be sent.
  await page.getByTestId('comment-submit').click()
  await expect(toSend(page)).toHaveCount(0)
  await expect(page.getByTestId('thread').getByRole('button', { name: /^Open image 1 from .* in large view$/ })).toBeVisible()
  expect(bodies(id).at(-1)).toBe('[img1]')
  await shoot(page, 'images-sent')
  await page.close()
})

test('Start work sends the images with the answer, and a finished request takes them too', async () => {
  const id = seed({ note: PILE, said: [asked], activity: { state: 'waiting' } })
  const page = await open(id)
  await option(page, 'Move the deck').check()
  await attach(page, image('one.png'))
  await page.getByTestId('start-work-button').click()
  await expect(page.getByTestId('status-label')).toHaveText('In progress')
  expect(bodies(id).at(-1)).toBe('Move the deck')
  await expect(page.getByTestId('thread').getByRole('button', { name: /^Open image 1 from/ })).toBeVisible()
  await page.close()

  const done = await open(seed({ note: PILE, status: 'done' }))
  await done.getByTestId('write-comment').click()
  await attach(done, image('late.png'))
  await done.getByTestId('comment-submit').click()
  await expect(done.getByTestId('thread').getByRole('button', { name: /^Open image 1 from/ })).toBeVisible()
  await done.close()
})

test('files over the limits are said at once, and a failed upload keeps the images', async () => {
  const id = seed(review)
  const page = await open(id)
  const error = page.getByTestId('status-box').getByRole('alert')
  await attach(page, image('notes.svg', { mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') }))
  await expect(error).toContainText('isn’t a PNG, JPEG or WebP image')
  await attach(page, image('big.png', { buffer: Buffer.alloc(2 * 1024 * 1024 + 1) }))
  await expect(error).toContainText('larger than 2 MB')
  await expect(toSend(page)).toHaveCount(0)
  await attach(page, ...[1, 2, 3, 4, 5].map((n) => image(`${n}.png`)))
  await expect(error).toContainText('at most 4')
  await expect(toSend(page)).toHaveCount(4)
  await page.route('**/attachments', (r) => r.abort())
  await page.getByTestId('comment-submit').click()
  await expect(page.getByTestId('status-box').getByRole('alert')).toBeVisible()
  await expect(toSend(page)).toHaveCount(4)
  expect(bodies(id).some((b) => b.includes('[img'))).toBe(false)
  await shoot(page, 'images-failed')
  await page.close()
})

test('a request of a project on OpenCode Go can be continued with Claude, by an admin only', async ({ browser }) => {
  const id = seed({ ...heldRound, activity: { state: 'held', reason: 'go_weekly', until: 3 * 24 * 60 * MIN } })
  const member = await signInMember(browser, projectId)
  const theirs = await member.newPage()
  await theirs.goto(url(id))
  await expect(title(theirs)).toHaveText(/^Waiting until/)
  await expect(theirs.getByTestId('continue-with-claude')).toHaveCount(0)
  expect((await member.request.post(`${NOOTED_URL}/api/projects/${projectId}/feedback/${id}/continue-with-claude`)).status()).toBe(403)

  const page = await open(id)
  await expect(page.getByTestId('status-box')).toContainText('The agent has a weekly limit, and it is nearly used up.')
  await shoot(page, 'go-continue-offered')
  await expect(page.getByTestId('continue-with-claude')).toHaveCount(0)
  await page.getByTestId('request-menu').click()
  await shoot(page, 'go-continue-menu')
  await page.getByTestId('continue-with-claude').click()
  await expect(page.getByTestId('on-claude')).toHaveText('This request continues with Claude.')
  await expect(page.getByTestId('continue-with-claude')).toHaveCount(0)
  await expect(page.locator('main')).toContainText('Continue with Claude.')
  expect(bodies(id)).toContain('Continue with Claude.')
  await shoot(page, 'go-continued')
  await theirs.reload()
  await expect(theirs.getByTestId('on-claude')).toBeVisible()
  await member.close()
  await page.close()
})
