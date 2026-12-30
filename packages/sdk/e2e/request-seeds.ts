import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readProject } from './helpers.ts'

export const MIN = 60_000
export type Said = {
  by: 'Josef' | 'Malcolm' | 'agent'
  text: string
  ago: number
  report?: boolean
  /** As comments from before the reply fields have them. */
  answers?: string[]
  question?: string
  options?: { label: string; note?: string; recommended?: boolean }[]
  summary?: string
  /** An agent's stored label, where it isn't 'Claude Code'. */
  label?: string
}
export interface Seed {
  note: string
  /** The agent's title. */
  title?: string
  status?: string
  said?: Said[]
  history?: { from: string; to: string; by: string; kind?: 'user' | 'agent'; ago: number; noPreview?: boolean }[]
  /** `until` is how long from now a held step is expected to start. */
  activity?: { state: string; detail?: string; ago?: number; seenAgo?: number; reason?: 'five_hour' | 'weekly' | 'go_five_hour' | 'go_weekly' | 'go_monthly' | 'paused'; until?: number }
  preview?: 'ready' | 'connecting' | 'unreachable'
  /** What the runner has reported about a released request. */
  deployment?: { release: 'github_release' | 'push_to_main'; devLive?: boolean; productionLive?: boolean }
  ago?: number
}

export function withDb<T>(fn: (db: DatabaseSync) => T): T {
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
  db.prepare('INSERT OR REPLACE INTO agent_activity (item_id, state, detail, since, heartbeat_at, hold_reason, hold_until) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id,
    a.state,
    a.detail ?? null,
    now - (a.ago ?? 0),
    // In the future, so that it doesn't become stale while the test looks at it.
    a.seenAgo === undefined ? now + 10 * MIN : now - a.seenAgo,
    a.reason ?? null,
    a.until === undefined ? null : now + a.until,
  )
}

const COMMENT = `INSERT INTO feedback_comments (id, item_id, author_kind, author_user_id, author_label, body, created_at, kind, report_blob_key, capture_count, page_url, captured_at, release, client_report_id, answers, question, options, summary)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, NULL, ?, ?, ?, ?, ?)`

function say(db: DatabaseSync, itemId: string, userId: string, c: Said): void {
  const agent = c.by === 'agent'
  const at = Date.now() - c.ago
  db.prepare(COMMENT).run(randomUUID(), itemId, agent ? 'agent' : 'user', userId, agent ? (c.label ?? 'Claude Code') : c.by, c.text, at, c.report ? 'report' : 'comment', c.report ? 'https://preview.example.com/play' : null, c.report ? at : null, c.report ? randomUUID() : null, c.answers ? JSON.stringify(c.answers) : null, c.question ?? null, c.options ? JSON.stringify(c.options) : null, c.summary ?? null)
}

/** What the runner reports later, while a page is open. */
export function setLive(itemId: string, live: { devLive: boolean; productionLive: boolean }): void {
  withDb((db) => db.prepare('UPDATE deployments SET dev_live = ?, production_live = ? WHERE item_id = ?').run(Number(live.devLive), Number(live.productionLive), itemId))
}

/** A comment that arrives while the page is open. */
export function addSaid(itemId: string, c: Said): void {
  withDb((db) => say(db, itemId, (db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }).id, c))
}

/** Writes a request straight to the e2e server's database, because only a running agent could produce most of these states. */
export function seedRequest(projectId: string, s: Seed): string {
  return withDb((db) => {
    const { id: userId } = db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string }
    const id = randomUUID()
    const now = Date.now()
    const created = now - (s.ago ?? 60 * MIN)
    db.prepare(
      `INSERT INTO feedback_items (id, project_id, client_report_id, reporter_id, note, url, captured_at, status, release, blob_key, capture_count, created_at, updated_at, preview_url, preview_status)
       VALUES (?, ?, ?, ?, ?, 'https://bung.example.com/play', ?, ?, 'v1.4', 'none', 0, ?, ?, ?, ?)`,
    ).run(id, projectId, randomUUID(), userId, s.note, created, s.status ?? 'new', created, now - (s.said?.at(-1)?.ago ?? 60 * MIN), s.preview ? 'https://preview.example.com/' : null, s.preview ?? null)
    db.prepare(COMMENT).run(id, id, 'user', userId, 'Josef', s.note, created, 'report', 'https://bung.example.com/play', created, randomUUID(), null, null, null, null)
    if (s.title) db.prepare('UPDATE feedback_items SET title = ? WHERE id = ?').run(s.title, id)
    for (const c of s.said ?? []) say(db, id, userId, c)
    for (const h of s.history ?? []) {
      db.prepare('INSERT INTO status_events (item_id, from_status, to_status, actor_kind, actor_label, no_preview, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, h.from, h.to, h.kind ?? 'user', h.by, h.noPreview ? 1 : 0, now - h.ago)
    }
    if (s.activity) setActivity(db, id, s.activity)
    const d = s.deployment
    if (d) {
      db.prepare('INSERT INTO deployments (item_id, merge_commit, merged_at, release, dev_live, production_live) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'a'.repeat(40), now - 10 * MIN, d.release, Number(d.devLive ?? false), Number(d.productionLive ?? false))
    }
    return id
  })
}

export const PILE = 'Make the discard pile easier to see on small phones. I keep snapping the wrong card because the top one is half hidden.'
export const started = { from: 'new', to: 'in_progress', by: 'Malcolm', ago: 50 * MIN }
export const discussion: Said[] = [
  { by: 'agent', text: 'On narrow screens the deck lies on top of the discard pile. Should I move the deck aside, or keep the overlap and put the discard pile in front?', ago: 55 * MIN },
  { by: 'Malcolm', text: 'Move the deck. And make the top card bigger if there’s room.', ago: 51 * MIN },
]
export const round1: Said[] = [{ by: 'agent', text: 'Moved the deck, made the top card larger. Round 1 is on the preview.', ago: 40 * MIN }]
export const round2: Said[] = [
  { by: 'Josef', text: 'Much better! But now the card count covers the corner of the card', ago: 30 * MIN, report: true },
  { by: 'agent', text: 'The count now sits below the pile, so nothing covers the card. I checked it at 320, 360 and 390 px wide.', summary: 'The count now sits below the pile.', ago: 20 * MIN },
]
