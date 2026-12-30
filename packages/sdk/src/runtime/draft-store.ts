// Keeps the report being written across a page reload, for this tab only. The note goes to sessionStorage
// at once; captures are too big for that and go to a database of their own (`nooted-draft`), which the
// queue's database can't block or be blocked by.
import type { Capture } from '@nooted/shared'
import { projectKey } from './auth/sign-in.ts'
import { log } from './safe.ts'
import { getState, setState, subscribe, type AppState, type ReportDraft } from './state.ts'

const DB_NAME = 'nooted-draft'
const STORE = 'captures'
/** Captures of tabs that were closed with a draft. */
const MAX_AGE_MS = 7 * 24 * 3_600_000

interface Meta {
  id: string
  note: string
  lastN: number
  openedAt: number
  url: string
  captures: number
}

interface Row {
  id: string
  captures: Capture[]
  savedAt: number
}

const key = (): string => `nooted:draft:${projectKey()}`

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

let db: Promise<IDBDatabase> | undefined

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const database = await (db ??= open())
    return await new Promise<T>((resolve, reject) => {
      const request = fn(database.transaction(STORE, mode).objectStore(STORE))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } catch (error) {
    log.warn('the draft could not be kept on this device', error)
    return undefined
  }
}

function readMeta(): Meta | null {
  try {
    const meta = JSON.parse(sessionStorage.getItem(key()) ?? 'null') as Partial<Meta> | null
    if (!meta || typeof meta.id !== 'string' || typeof meta.note !== 'string' || typeof meta.url !== 'string') return null
    if (!Number.isFinite(meta.openedAt) || !Number.isFinite(meta.lastN)) return null
    return meta as Meta
  } catch {
    return null
  }
}

function writeMeta(meta: Meta | null): void {
  try {
    if (meta) sessionStorage.setItem(key(), JSON.stringify(meta))
    else sessionStorage.removeItem(key())
  } catch {
    // The draft then only lives in memory.
  }
}

const isEmpty = (note: string, captures: readonly unknown[]): boolean => note.trim() === '' && captures.length === 0

let id: string | undefined
let keptDraft: ReportDraft | undefined
let keptCaptures: readonly Capture[] = []
let keptNote = ''

function keep({ draft, note }: AppState): void {
  if (draft === keptDraft && note === keptNote && (draft?.captures ?? keptCaptures) === keptCaptures) return
  const had = keptCaptures.length > 0
  const captures = draft?.captures ?? []
  const changed = captures !== keptCaptures
  keptDraft = draft
  keptNote = note
  keptCaptures = captures
  if (!draft || isEmpty(note, captures)) {
    writeMeta(null)
    if (id && had) void run('readwrite', (store) => store.delete(id!) as IDBRequest<unknown>)
    return
  }
  id ??= crypto.randomUUID()
  writeMeta({ id, note, lastN: draft.lastN, openedAt: draft.openedAt, url: draft.url, captures: captures.length })
  if (changed && (captures.length > 0 || had)) {
    const row: Row = { id, captures: [...captures], savedAt: Date.now() }
    void run('readwrite', (store) => store.put(row) as IDBRequest<unknown>)
  }
}

async function prune(): Promise<void> {
  const rows = (await run<Row[]>('readonly', (store) => store.getAll() as IDBRequest<Row[]>)) ?? []
  for (const row of rows) {
    if (row.id !== id && Date.now() - row.savedAt > MAX_AGE_MS) await run('readwrite', (store) => store.delete(row.id) as IDBRequest<unknown>)
  }
}

/** Brings back the draft from before a reload, then keeps every change. Resolves when the draft is back. */
export async function startDraftStore(): Promise<() => void> {
  const meta = readMeta()
  if (meta) {
    id = meta.id
    const row = meta.captures > 0 ? await run<Row | undefined>('readonly', (store) => store.get(meta.id) as IDBRequest<Row | undefined>) : undefined
    const { draft, note } = getState()
    // Unless something was already written while the captures were loading.
    if (isEmpty(note, draft?.captures ?? [])) {
      const { lastN, openedAt, url } = meta
      setState({ note: meta.note, draft: { note: '', captures: row?.captures ?? [], lastN, openedAt, url } })
      keptCaptures = getState().draft!.captures
      keptDraft = getState().draft
      keptNote = meta.note
    }
    if (meta.captures > 0) void prune()
  }
  keep(getState())
  return subscribe(keep)
}
