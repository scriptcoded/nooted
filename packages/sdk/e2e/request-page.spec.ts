import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { NOOTED_URL, STORAGE_STATE } from './env.ts'
import { readProject } from './helpers.ts'

// The request page in every situation. Requests are written straight to the e2e server's database, because only a
// running agent could produce most of these states. SHOTS=<dir> also saves a picture of each.

test.describe.configure({ mode: 'serial' })

const MIN = 60_000
let projectId = ''
let context: BrowserContext
let userId = ''

type Said = { by: 'Josef' | 'Malcolm' | 'agent'; text: string; ago: number; report?: boolean }
interface Seed {
  note: string
  status?: string
  said?: Said[]
  history?: { from: string; to: string; by: string; kind?: 'user' | 'agent'; ago: number; noPreview?: boolean }[]
  activity?: { state: string; detail?: string; ago?: number; seenAgo?: number }
  preview?: 'ready' | 'connecting' | 'unreachable'
  ago?: number
}

function withDb<T>(fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(readProject().dataDir, 'nooted.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    return fn(db)
  } finally {
    db.close()
  }
}

function setActivity(db: DatabaseSync, id: string, a: NonNullable<Seed['activity']>): void {
  const now = Date.now()
  db.prepare('INSERT OR REPLACE INTO agent_activity (item_id, state, detail, since, heartbeat_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    a.state,
    a.detail ?? null,
    now - (a.ago ?? 0),
    // In the future, so that it doesn't become stale while the test looks at it.
    a.seenAgo === undefined ? now + 10 * MIN : now - a.seenAgo,
  )
}

function seed(s: Seed): string {
  return withDb((db) => {
    const id = randomUUID()
    const now = Date.now()
    const created = now - (s.ago ?? 60 * MIN)
    const comment = db.prepare(
      `INSERT INTO feedback_comments (id, item_id, author_kind, author_user_id, author_label, body, created_at, kind, report_blob_key, capture_count, page_url, captured_at, release, client_report_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?)`,
    )
    db.prepare(
      `INSERT INTO feedback_items (id, project_id, client_report_id, reporter_id, note, url, captured_at, status, release, blob_key, capture_count, created_at, updated_at, preview_url, preview_status)
       VALUES (?, ?, ?, ?, ?, 'https://bung.example.com/play', ?, ?, 'v1.4', 'none', 0, ?, ?, ?, ?)`,
    ).run(id, projectId, randomUUID(), userId, s.note, created, s.status ?? 'new', created, now - (s.said?.at(-1)?.ago ?? 60 * MIN), s.preview ? 'https://preview.example.com/' : null, s.preview ?? null)
    comment.run(id, id, 'user', userId, 'Josef', s.note, created, 'report', 'https://bung.example.com/play', created, randomUUID())
    for (const c of s.said ?? []) {
      const agent = c.by === 'agent'
      comment.run(randomUUID(), id, agent ? 'agent' : 'user', userId, agent ? 'Claude Code' : c.by, c.text, now - c.ago, c.report ? 'report' : 'comment', c.report ? 'https://preview.example.com/play' : null, c.report ? now - c.ago : null, c.report ? randomUUID() : null)
    }
    for (const h of s.history ?? []) {
      db.prepare('INSERT INTO status_events (item_id, from_status, to_status, actor_kind, actor_label, no_preview, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, h.from, h.to, h.kind ?? 'user', h.by, h.noPreview ? 1 : 0, now - h.ago)
    }
    if (s.activity) setActivity(db, id, s.activity)
    return id
  })
}

const PILE = 'Make the discard pile easier to see on small phones. I keep snapping the wrong card because the top one is half hidden.'
const started = { from: 'new', to: 'in_progress', by: 'Malcolm', ago: 50 * MIN }
const discussion: Said[] = [
  { by: 'agent', text: 'On narrow screens the deck lies on top of the discard pile. Should I move the deck aside, or keep the overlap and put the discard pile in front?', ago: 55 * MIN },
  { by: 'Malcolm', text: 'Move the deck. And make the top card bigger if there’s room.', ago: 51 * MIN },
]
const round1: Said[] = [{ by: 'agent', text: 'Moved the deck, made the top card larger. Round 1 is on the preview.', ago: 40 * MIN }]
const round2: Said[] = [
  { by: 'Josef', text: 'Much better! But now the card count covers the corner of the card', ago: 30 * MIN, report: true },
  { by: 'agent', text: 'The count now sits below the pile, so nothing covers the card. I checked it at 320, 360 and 390 px wide.', ago: 20 * MIN },
]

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
  userId = withDb((db) => (db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }).id)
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
  for (const b of await page.getByTestId('status-box').getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44)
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
