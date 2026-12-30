// One capture in the drawer: thumbnail, what it shows, and a remove button. The row opens the large view by
// click, Enter or Space.
import type { Capture } from '@nooted/shared'
import type { ReplayApi } from '../../replay/types.ts'
import { useState } from 'preact/hooks'
import { captureDetail, captureLabel } from './capture-info.ts'
import { CapturePreview } from './CapturePreview.tsx'
import { Icon, PlaceholderTile } from './icons.tsx'

export interface CaptureRowProps {
  capture: Capture
  /** The replay player, or null when it isn't loaded (yet, or at all): the row then shows a placeholder tile. */
  api: ReplayApi | null
  onOpen: () => void
  onRemove: () => void
  onStyleViolation: () => void
}

export function CaptureRow({ capture, api, onOpen, onRemove, onStyleViolation }: CaptureRowProps) {
  const [failed, setFailed] = useState(false)
  const label = captureLabel(capture)
  const detail = captureDetail(capture)
  const called = `${label.toLowerCase()} ${capture.n}`
  return (
    <li class="row" data-nooted-card={capture.n}>
      <div
        class="row-main"
        role="button"
        tabIndex={0}
        aria-label={`${capture.demo ? 'Play' : 'Open'} ${called}: ${detail}`}
        onClick={onOpen}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onOpen()
          }
        }}
      >
        {api && !failed ? (
          <CapturePreview capture={capture} api={api} onStyleViolation={onStyleViolation} onFail={() => setFailed(true)} />
        ) : (
          <PlaceholderTile demo={capture.demo} />
        )}
        <span class="row-text">
          <span class="row-line1">
            <strong>[{capture.n}]</strong> {label}
          </span>
          <span class="row-line2">{detail}</span>
        </span>
      </div>
      <button type="button" class="round" aria-label={`Remove ${called}`} title="Remove" onClick={onRemove}>
        <Icon name="close" size={18} />
      </button>
    </li>
  )
}
