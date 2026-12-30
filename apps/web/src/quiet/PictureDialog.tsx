import { useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { formatClock, pagePath } from '../format.ts'
import { CapturePlayer, type PlayerHandle } from '../replay/CapturePlayer.tsx'
import { useCaptureEvents } from '../replay/useCaptureEvents.ts'
import type { Capture, Mark, Picture } from './types.ts'
import { Button, Icon } from './ui.tsx'
import { when } from './time.ts'

export const attachmentUrl = (projectId: string, itemId: string, id: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(id)}`

const markName = (m: Mark) => m.name || m.text || m.tag

function captureTitle(capture: Capture): string {
  if (capture.demo) return `Recording, ${formatClock(capture.durationMs)}`
  if (capture.marks.length === 0) return 'Screenshot of the whole page'
  return `Screenshot of ${capture.marks.map(markName).join(', ')}`
}

/** The large view of a capture or an attached image. */
export function PictureDialog({ projectId, itemId, picture, onClose }: { projectId: string; itemId: string; picture: Picture | null; onClose: () => void }) {
  return (
    <Dialog.Root open={picture !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-10 bg-black/60" />
        <Dialog.Popup className="nt fixed inset-x-0 top-1/2 z-10 mx-auto flex max-h-[calc(100dvh-24px)] w-[min(1080px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-box border border-solid border-border bg-background p-3.5 outline-none">
          {picture && (
            <>
              <div className="flex items-center gap-3">
                <Dialog.Title className="min-w-0 flex-1 truncate pl-1 text-status font-semibold">
                  {picture.kind === 'capture' ? (
                    <>
                      [{picture.capture.n}] {captureTitle(picture.capture)}
                    </>
                  ) : (
                    `Image ${picture.attachment.n} from ${picture.comment.authorLabel}`
                  )}
                </Dialog.Title>
                <Dialog.Close aria-label="Close" className="flex size-control shrink-0 items-center justify-center rounded-full hover:bg-accent">
                  <Icon name="close" />
                </Dialog.Close>
              </div>
              {picture.kind === 'capture' ? (
                <LargeCapture projectId={projectId} itemId={itemId} commentId={picture.comment.id} capture={picture.capture} />
              ) : (
                <img src={attachmentUrl(projectId, itemId, picture.attachment.id)} alt={`Attached by ${picture.comment.authorLabel}`} className="mx-auto max-h-[75dvh] max-w-full rounded-option object-contain" />
              )}
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function LargeCapture({ projectId, itemId, commentId, capture }: { projectId: string; itemId: string; commentId: string; capture: Capture }) {
  const events = useCaptureEvents(projectId, itemId, commentId, capture.n, true)
  const handle = useRef<PlayerHandle>(null)
  const [zoomed, setZoomed] = useState(true)
  const [playing, setPlaying] = useState(false)
  return (
    <>
      <CapturePlayer ref={handle} large capture={capture} events={events.data} failed={events.isError} zoomed={zoomed} onPlayingChange={setPlaying} />
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5 px-1">
        <span className="min-w-0 text-second text-muted-foreground wrap-anywhere" title={capture.url}>
          {pagePath(capture.url)}, {when(new Date(capture.capturedAt).getTime())}
        </span>
        {capture.demo && (
          <Button variant="main" disabled={!events.data} onClick={() => handle.current?.toggle()} className="flex items-center gap-2">
            <Icon name={playing ? 'pause' : 'play'} />
            {playing ? 'Pause' : 'Play'}
          </Button>
        )}
        {!capture.demo && capture.marks.length > 0 && <Button onClick={() => setZoomed((z) => !z)}>{zoomed ? 'Show whole page' : 'Zoom to selection'}</Button>}
      </div>
      {!capture.demo && capture.marks.length > 0 && (
        <ul className="flex flex-col border-t border-solid border-border px-1">
          {capture.marks.map((m, i) => (
            <Element key={i} mark={m} />
          ))}
        </ul>
      )}
    </>
  )
}

function Element({ mark }: { mark: Mark }) {
  const [copied, setCopied] = useState(false)
  const excerpt = mark.text && mark.text !== markName(mark) ? mark.text : ''
  const copy = () => {
    void navigator.clipboard?.writeText(mark.selector).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      },
      () => undefined,
    )
  }
  return (
    <li data-testid="capture-element" className="relative flex items-center gap-3 border-b border-solid border-border py-2.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <span className="font-medium wrap-anywhere">{markName(mark)}</span>
        {mark.role && <span className="text-muted-foreground">, {mark.role}</span>}
        {excerpt && <p className="line-clamp-2 text-second text-muted-foreground wrap-anywhere">{excerpt}</p>}
        {mark.selector && (
          <code data-testid="capture-selector" className="block font-mono text-small text-muted-foreground wrap-anywhere">
            {mark.selector}
          </code>
        )}
      </div>
      {mark.selector && (
        <button type="button" onClick={copy} className="flex min-h-control shrink-0 items-center gap-2 rounded-button px-3 text-second hover:bg-accent">
          <Icon name={copied ? 'check' : 'copy'} size={16} />
          Copy selector
        </button>
      )}
      <span role="status" className="sr-only">
        {copied && 'Copied'}
      </span>
    </li>
  )
}
