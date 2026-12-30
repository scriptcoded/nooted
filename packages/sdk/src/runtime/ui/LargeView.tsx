// One capture, large. A modal dialog, so it has room whatever edge the bar is on.
import type { Capture } from '@nooted/shared'
import { useLayoutEffect, useRef } from 'preact/hooks'
import type { ReplayApi } from '../../replay/types.ts'
import { captureTitle, pointedNames } from './capture-info.ts'
import { CapturePreview } from './CapturePreview.tsx'
import { Icon, PlaceholderTile } from './icons.tsx'

export interface LargeViewProps {
  capture: Capture
  api: ReplayApi | null
  onClose: () => void
  onStyleViolation: () => void
}

export function LargeView({ capture, api, onClose, onStyleViolation }: LargeViewProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  const close = () => dialog.current?.close() // gives focus back to the row, then onClose runs
  const title = captureTitle(capture)
  return (
    <dialog
      ref={dialog}
      class="large"
      aria-label={`[${capture.n}] ${title}`}
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && close()}
      // The browser closes it on Escape; the drawer must not close as well.
      onKeyDown={(event) => event.key === 'Escape' && event.stopPropagation()}
    >
      <div class="large-inner">
        <div class="large-head">
          <strong class="large-title" title={capture.demo ? undefined : pointedNames(capture)}>
            [{capture.n}] {title}
          </strong>
          <button type="button" class="round" aria-label="Close" title="Close" onClick={close}>
            <Icon name="close" size={18} />
          </button>
        </div>
        {api ? (
          <CapturePreview capture={capture} api={api} large onStyleViolation={onStyleViolation} />
        ) : (
          <>
            <PlaceholderTile demo={capture.demo} large />
            <p class="note-line" role="status">Preview unavailable</p>
          </>
        )}
      </div>
    </dialog>
  )
}
