// The boxes around marked elements while taking a screenshot. They never take a pointer event.
import { useEffect, useMemo, useState } from 'preact/hooks'
import { describeElement } from '../capture/describe.ts'
import { getHover, getMarked, subscribeMarking } from '../capture/marking.ts'

function nameOf(element: Element): string {
  const { name, text, tag } = describeElement(element, 0)
  const label = name || text || tag
  return label.length > 32 ? `${label.slice(0, 31)}…` : label
}

function Box({ element, kind }: { element: Element; kind: 'marked' | 'hover' }) {
  const label = useMemo(() => (kind === 'marked' ? nameOf(element) : ''), [element, kind])
  if (!element.isConnected) return null
  const r = element.getBoundingClientRect()
  return (
    <div
      class={`hl ${kind}`}
      data-nooted-highlight={kind}
      style={{ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }}
    >
      {label && <span class={r.bottom > window.innerHeight - 40 ? 'hl-name above' : 'hl-name'}>{label}</span>}
    </div>
  )
}

export function Highlights() {
  const [, rerender] = useState(0)
  useEffect(() => subscribeMarking(() => rerender((n) => n + 1)), [])
  const hover = getHover()
  const marked = getMarked()
  return (
    <div class="hl-layer" aria-hidden="true">
      {hover && !marked.includes(hover) && <Box element={hover} kind="hover" />}
      {marked.map((element) => (
        <Box key={element} element={element} kind="marked" />
      ))}
    </div>
  )
}
