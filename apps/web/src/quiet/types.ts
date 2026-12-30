import type { StatusEvent } from '@nooted/shared/rounds'
import type { PlayerCapture } from '../replay/CapturePlayer.tsx'

export interface Mark {
  rect: { x: number; y: number; width: number; height: number }
  name?: string
  role?: string
  text: string
  tag: string
  selector: string
}

export interface Capture extends PlayerCapture {
  url: string
  capturedAt: string | number
  marks: Mark[]
}

export interface Report {
  url: string
  capturedAt?: string | number
  release: string | null
  device?: { userAgent: string; viewport: { width: number; height: number; devicePixelRatio: number } } | null
  legacy?: boolean
  captures: Capture[]
}

/** A comment as the detail API sends it; its generated type is looser (device and marks are plain JSON there). */
export interface Comment {
  id: string
  authorKind: string
  authorLabel: string
  body: string
  createdAt: number
  attachments: { id: string; n: number; contentType: string }[]
  /** The answers an agent suggests with its comment. */
  answers: string[] | null
  kind?: string
  report?: Report | null
  reportUnavailable?: boolean
}

export type { StatusEvent }

/** What the large view shows: a capture of a report, or an image the agent attached. */
export type Picture =
  | { kind: 'capture'; comment: Comment; capture: Capture }
  | { kind: 'image'; comment: Comment; attachment: Comment['attachments'][number] }

export const pictureKey = (p: Picture) => (p.kind === 'capture' ? `${p.comment.id}:${p.capture.n}` : `${p.comment.id}:img${p.attachment.n}`)

/** The pictures of a comment, in the order its text counts them. */
export const picturesOf = (comment: Comment): Picture[] => [
  ...comment.attachments.map((attachment) => ({ kind: 'image' as const, comment, attachment })),
  ...(comment.report?.captures ?? []).map((capture) => ({ kind: 'capture' as const, comment, capture })),
]
