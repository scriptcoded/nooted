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

test('a question: the answer is sent before the work starts', async () => {
  const id = seed({ note: PILE, said: [{ ...discussion[0]!, ago: 5 * MIN }], activity: { state: 'waiting' } })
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
  await expect(page.getByTestId('status-select')).toContainText('In progress')
  await expect(page.getByTestId('status-event')).toHaveText(/pressed Start work at/)
  await expect(page.getByTestId('comment-input')).toHaveValue('')
  expect(bodies(id).at(-1)).toBe('Move the deck aside')
  // The answer belongs to the request, the start to round 1.
  await expect(page.getByTestId('request-section')).toContainText('Move the deck aside')
  await expect(page.getByTestId('round')).toHaveCount(1)
  await page.close()
})

test('an answer can be sent without starting the work', async () => {
  const id = seed({ note: PILE, said: [discussion[0]!], activity: { state: 'waiting' } })
  const page = await open(id)
  await page.getByTestId('comment-input').fill('What would you do?')
  await page.getByRole('button', { name: 'More ways to send' }).click()
  await page.getByTestId('send-only').click()
  await expect(page.getByTestId('request-section')).toContainText('What would you do?')
  expect(row(id).status).toBe('new')
  await page.close()
})

const WHERE = 'Should I move the deck aside, or keep the overlap and put the discard pile in front? I would move the deck.'
const asked: Said = { by: 'agent', text: WHERE, ago: 5 * MIN, answers: ['Move the deck', 'Pile in front'] }
const reviewed: Said = { by: 'agent', text: 'Moved the deck. Should the card count move too? I would leave it where it is, since it covers nothing at any width I tried.', ago: 5 * MIN, answers: ['Leave the count', 'Move it below the pile', 'Hide it on phones'] }
const answers = (page: Page) => page.getByRole('group', { name: 'Answers to the agent' })
const answer = (page: Page, name: string) => answers(page).getByRole('button', { name, exact: true })
const field = (page: Page) => page.getByTestId('comment-input')
const review: Seed = { note: PILE, status: 'in_progress', history: [started], said: [...discussion, reviewed], activity: { state: 'waiting' }, preview: 'ready' }

test('answers are offered with a question, a review and by an agent that reports nothing', async () => {
  for (const [name, s, heading] of [
    ['answers-question', { note: PILE, said: [asked], activity: { state: 'waiting' } }, 'Your turn: answer the agent'],
    ['answers-review', review, 'Your turn: try round 1'],
    ['answers-start', { note: PILE, said: [asked] }, 'Your turn: start the work'],
    ['answers-idle', { note: PILE, status: 'in_progress', said: [asked] }, 'In progress'],
  ] as const) {
    const id = seed(s)
    const page = await open(id, name)
    await expect(title(page)).toHaveText(heading)
    await expect(page.getByTestId('status-box')).toContainText(s.said.at(-1)!.text)
    await expect(answers(page).getByRole('button')).toHaveText(s.said.at(-1)!.answers!)
    for (const button of await answers(page).getByRole('button').all()) await expect(button).toHaveAttribute('aria-pressed', 'false')
    await expect(field(page)).toBeVisible()
    await page.close()
  }
})

test('no answers while the agent works, when the runner is silent, on needing attention, or after a reply', async () => {
  const running: Seed = { note: PILE, status: 'in_progress', history: [started], said: [asked] }
  for (const s of [
    { ...running, activity: { state: 'implementing' } },
    { ...running, activity: { state: 'waiting', seenAgo: 3 * MIN } },
    { ...running, activity: { state: 'needs_attention', detail: 'The preview did not start' } },
    { ...running, activity: { state: 'waiting' }, said: [asked, { by: 'Josef', text: 'Move it', ago: MIN }] },
    { ...running, activity: { state: 'waiting' }, said: [asked, { by: 'agent', text: 'Never mind, I moved it.', ago: MIN }] },
  ] satisfies Seed[]) {
    const page = await open(seed(s))
    await expect(field(page)).toBeVisible()
    await expect(answers(page)).toHaveCount(0)
    await page.close()
  }
})

test('pressing selects or clears and sends nothing, also from the keyboard', async () => {
  const id = seed({ note: PILE, said: [asked], activity: { state: 'waiting' } })
  const page = await open(id)
  const [move, pile] = [answer(page, 'Move the deck'), answer(page, 'Pile in front')]
  await move.click()
  await expect(move).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Start work sends the selected answer, and the agent begins.')).toBeVisible()
  await shoot(page, 'answers-selected')
  await pile.click()
  await expect(move).toHaveAttribute('aria-pressed', 'false')
  await expect(pile).toHaveAttribute('aria-pressed', 'true')
  await pile.click()
  await expect(pile).toHaveAttribute('aria-pressed', 'false')

  await field(page).focus()
  await page.keyboard.press('Shift+Tab')
  await expect(pile).toBeFocused()
  await page.keyboard.press('Space')
  await expect(pile).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await expect(move).toHaveAttribute('aria-pressed', 'true')
  await expect(pile).toHaveAttribute('aria-pressed', 'false')
  await expect(move).toBeFocused()
  expect(bodies(id)).toEqual([PILE, WHERE])
  expect(row(id).status).toBe('new')
  await page.close()
})

test('Start work sends the selected answer and starts', async () => {
  const id = seed({ note: PILE, said: [asked], activity: { state: 'waiting' } })
  const page = await open(id)
  await answer(page, 'Move the deck').click()
  await page.getByTestId('start-work-button').click()
  await expect(page.getByTestId('status-select')).toContainText('In progress')
  expect(bodies(id)).toEqual([PILE, WHERE, 'Move the deck'])
  await expect(page.getByTestId('request-section')).toContainText('Move the deck')
  await expect(answers(page)).toHaveCount(0)
  await page.close()
})

test('the selected answer can be sent without starting, with what is written after it', async () => {
  const id = seed({ note: PILE, said: [asked], activity: { state: 'waiting' } })
  const page = await open(id)
  await answer(page, 'Move the deck').click()
  await field(page).fill('Also bigger cards')
  await expect(page.getByText('Start work sends the selected answer and your text, and the agent begins.')).toBeVisible()
  await shoot(page, 'answers-selected-and-text')
  await page.getByRole('button', { name: 'More ways to send' }).click()
  await page.getByTestId('send-only').click()
  await expect(field(page)).toHaveValue('')
  await expect(answers(page)).toHaveCount(0)
  expect(bodies(id).slice(2)).toEqual(['Move the deck\n\nAlso bigger cards'])
  expect(row(id).status).toBe('new')
  await page.close()
})

test('in a review the answer alone can be sent, with Comment or Ctrl+Enter, and approves nothing', async () => {
  for (const send of ['button', 'keys']) {
    const id = seed({ ...review, said: [{ ...reviewed, answers: ['Approve and merge', 'Not yet'] }] })
    const page = await open(id)
    await expect(page.getByTestId('comment-submit')).toHaveAttribute('aria-disabled', 'true')
    await answer(page, 'Approve and merge').click()
    if (send === 'button') await page.getByTestId('comment-submit').click()
    else await field(page).press('Control+Enter')
    await expect(answers(page)).toHaveCount(0)
    await expect(page.getByTestId('thread')).toContainText('Approve and merge')
    expect(bodies(id).slice(2)).toEqual(['Approve and merge'])
    expect(row(id).status).toBe('in_progress')
    await expect(page.getByTestId('approve-button')).toBeEnabled()
    await page.close()
  }
})

test('when sending fails, the selection and the text are kept', async () => {
  const id = seed(review)
  const page = await open(id)
  await page.route('**/comments', (r) => r.abort())
  await answer(page, 'Leave the count').click()
  await field(page).fill('for now')
  await page.getByTestId('comment-submit').click()
  await expect(page.getByTestId('status-box').getByRole('alert')).toBeVisible()
  await expect(answer(page, 'Leave the count')).toHaveAttribute('aria-pressed', 'true')
  await expect(field(page)).toHaveValue('for now')
  await shoot(page, 'answers-failed')
  await page.close()
})

test('a selection is dropped when the question is replaced or somebody else replies', async () => {
  for (const next of [
    { by: 'agent', text: 'Another thing: how big?', ago: 0, answers: ['Move the deck', 'Bigger'] },
    { by: 'Josef', text: 'Move it, please', ago: 0 },
  ] satisfies Said[]) {
    const id = seed(review)
    const page = await open(id)
    await answer(page, 'Leave the count').click()
    await field(page).fill('and more')
    addSaid(id, next)
    if (next.answers) {
      // Even an answer with the same words is not selected in the new question.
      await expect(answers(page).getByRole('button')).toHaveText(next.answers, { timeout: 15_000 })
      for (const button of await answers(page).getByRole('button').all()) await expect(button).toHaveAttribute('aria-pressed', 'false')
    } else await expect(answers(page)).toHaveCount(0, { timeout: 15_000 })
    await page.getByTestId('comment-submit').click()
    await expect(field(page)).toHaveValue('')
    expect(bodies(id).at(-1)).toBe('and more')
    await page.close()
  }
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
  await expect(page.getByTestId('round')).toContainText('Josef, from the preview')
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
  await expect(page.getByTestId('status-select')).toContainText('Approved')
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
  await page.getByTestId('status-select').click()
  await expect(page.getByTestId('status-option-new')).toBeVisible()
  await page.mouse.click(at.x + at.width - 5, at.y + at.height / 2)
  await expect(page.getByTestId('status-option-new')).toBeHidden()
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
  await expect(page.getByTestId('status-select')).toContainText('Approved')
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
