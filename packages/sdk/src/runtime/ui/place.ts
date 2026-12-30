// Where the bar sits. It is always docked to an edge of the page: `edge`, plus how far along it (`right` is
// the gap to the page's right side, used on the top and bottom edges; `low` the gap to its bottom, used on the
// left and right edges). Pure, apart from load and save.

export type Edge = 'top' | 'right' | 'bottom' | 'left'

export interface Place {
  /** Unset until the person has moved the bar: then the default for the screen is used. */
  edge?: Edge
  right: number
  low: number
}

/** The page, and how much of an edge the bar takes there. The lengths come from the styles (see `readView` in Dock). */
export interface View {
  w: number
  h: number
  /** The bar on the top or bottom edge. */
  bar: number
  /** The bar on a side, and the same for a capture's controls. */
  side: number
  mode: number
}

/** What is docked: the bar (with or without its drawer), a capture mode, or the tab left by hiding. */
export type Kind = 'bar' | 'mode' | 'tab'

const TAB_LENGTH = 110
const STEP = 24
const KEY = 'nooted:place'

export const DEFAULT_PLACE: Place = { right: 112, low: 106 }

export const isSide = (edge: Edge): boolean => edge === 'left' || edge === 'right'

/** Too small for the bar on a side (its drawer opens inward): full width, at the top or bottom. */
export const isNarrow = (view: View): boolean => view.w < 700 || view.h < view.side + 28

/** How much of the edge it takes. The tab and a capture's controls are as long as their text: pass their measured length. */
export function lengthOf(view: View, kind: Kind, side: boolean, measured?: number): number {
  if (kind === 'tab') return measured ?? TAB_LENGTH
  if (side) return kind === 'mode' ? Math.max(view.mode, measured ?? 0) : view.side
  return view.bar
}

const clamp = (value: number, max: number): number => Math.round(Math.max(0, Math.min(Math.max(0, max), value)))

/** The edge in use: a place saved on a side doesn't fit a narrow screen, and phones start at the top, clear of the keyboard. */
export function edgeOf(place: Place, view: View): Edge {
  if (isNarrow(view)) return place.edge === 'top' || place.edge === 'bottom' ? place.edge : 'top'
  return place.edge ?? 'bottom'
}

/** The place as shown: inside the page whatever the window's size is now. The saved place is left as it was. */
export function shown(place: Place, view: View, kind: Kind, measured?: number): Required<Place> {
  return {
    edge: edgeOf(place, view),
    right: clamp(place.right, view.w - lengthOf(view, kind, false, measured)),
    low: clamp(place.low, view.h - lengthOf(view, kind, true, measured)),
  }
}

export interface Drag {
  from: Required<Place>
  /** The bar's centre when the drag began. */
  cx: number
  cy: number
}

/** The place for a bar dragged by (dx, dy): its centre decides the edge. */
export function dragTo(drag: Drag, dx: number, dy: number, view: View, kind: Kind, measured?: number): Required<Place> {
  const x = drag.cx + dx
  const y = drag.cy + dy
  const distances: [Edge, number][] = [
    ['bottom', view.h - y],
    ['top', y],
  ]
  if (!isNarrow(view)) distances.push(['right', view.w - x], ['left', x])
  const edge = distances.reduce((a, b) => (b[1] < a[1] ? b : a))[0]
  const side = isSide(edge)
  // Along the same direction it follows the pointer exactly; around a corner it centres on the bar's centre.
  const same = side === isSide(drag.from.edge)
  const length = lengthOf(view, kind, side, measured)
  return {
    edge,
    right: side ? drag.from.right : clamp(same ? drag.from.right - dx : view.w - x - length / 2, view.w - length),
    low: side ? clamp(same ? drag.from.low - dy : view.h - y - length / 2, view.h - length) : drag.from.low,
  }
}

/** The place after an arrow key: along the edge, then around the corner, or across to the opposite edge. Null for other keys. */
export function nudge(at: Required<Place>, key: string, view: View, kind: Kind, measured?: number): Required<Place> | null {
  const side = isSide(at.edge)
  const narrow = isNarrow(view)
  const maxRight = Math.max(0, view.w - lengthOf(view, kind, false, measured))
  const maxLow = Math.max(0, view.h - lengthOf(view, kind, true, measured))
  const corner = { right: at.edge === 'left' ? maxRight : 0, low: at.edge === 'top' ? maxLow : 0 }
  switch (key) {
    case 'ArrowUp':
      if (side && at.low < maxLow) return { ...at, low: clamp(at.low + STEP, maxLow) }
      return { ...at, edge: 'top', right: side ? corner.right : at.right }
    case 'ArrowDown':
      if (side && at.low > 0) return { ...at, low: clamp(at.low - STEP, maxLow) }
      return { ...at, edge: 'bottom', right: side ? corner.right : at.right }
    case 'ArrowLeft':
      if (narrow) return null
      if (!side && at.right < maxRight) return { ...at, right: clamp(at.right + STEP, maxRight) }
      return { ...at, edge: 'left', low: side ? at.low : corner.low }
    case 'ArrowRight':
      if (narrow) return null
      if (!side && at.right > 0) return { ...at, right: clamp(at.right - STEP, maxRight) }
      return { ...at, edge: 'right', low: side ? at.low : corner.low }
    default:
      return null
  }
}

const EDGES: readonly unknown[] = ['top', 'right', 'bottom', 'left']

/** The remembered place on this device, for this app (localStorage is per origin). */
export function loadPlace(): Place {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Place> | null
    if (saved && Number.isFinite(saved.right) && Number.isFinite(saved.low)) {
      return { edge: EDGES.includes(saved.edge) ? saved.edge : undefined, right: Math.max(0, saved.right!), low: Math.max(0, saved.low!) }
    }
  } catch {
    // Fall through to the default.
  }
  return DEFAULT_PLACE
}

export function savePlace(place: Place): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(place))
  } catch {
    // The place just won't be remembered.
  }
}
