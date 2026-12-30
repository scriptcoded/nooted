import { useEffect, useRef, useState } from 'react'
import { CapturePlayer } from '../replay/CapturePlayer.tsx'
import { useCaptureEvents } from '../replay/useCaptureEvents.ts'
import { attachmentUrl } from './PictureDialog.tsx'
import { pictureKey, type Picture } from './types.ts'

/** A picture in the thread; opens its large view. */
export function PictureButton({ projectId, itemId, picture, onOpen }: { projectId: string; itemId: string; picture: Picture; onOpen: (p: Picture) => void }) {
  const { authorLabel } = picture.comment
  return (
    <button
      type="button"
      onClick={() => onOpen(picture)}
      data-testid="capture-open"
      data-picture={pictureKey(picture)}
      aria-label={picture.kind === 'capture' ? `Open ${authorLabel}’s capture ${picture.capture.n} in large view` : `Open image ${picture.attachment.n} from ${authorLabel} in large view`}
      className="relative h-[180px] w-[220px] shrink-0 cursor-zoom-in overflow-hidden rounded-option border border-solid border-border hover:border-muted-foreground max-[420px]:w-full"
    >
      {picture.kind === 'capture' ? (
        <>
          <Thumb projectId={projectId} itemId={itemId} picture={picture} />
          <span aria-hidden="true" className="absolute top-2 left-2 rounded-full bg-black/70 px-2 py-0.5 text-[13px] font-medium text-white">
            {picture.capture.n}
          </span>
        </>
      ) : (
        <img src={attachmentUrl(projectId, itemId, picture.attachment.id)} alt="" loading="lazy" className="size-full object-cover" />
      )}
    </button>
  )
}

function Thumb({ projectId, itemId, picture }: { projectId: string; itemId: string; picture: Extract<Picture, { kind: 'capture' }> }) {
  const root = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  // Recordings, and with them the player, are only loaded once the picture is close to being seen.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        setNear(true)
        observer.disconnect()
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const events = useCaptureEvents(projectId, itemId, picture.comment.id, picture.capture.n, near)
  return (
    <div ref={root} className="size-full">
      <CapturePlayer capture={picture.capture} events={events.data} failed={events.isError} />
    </div>
  )
}
