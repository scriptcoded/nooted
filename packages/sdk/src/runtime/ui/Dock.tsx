// The docked bar: always on an edge of the page, with a drawer that opens inward. The same bar stays in
// place whether the drawer is open or not; a capture replaces it with Cancel and Done or Stop, and hiding it
// leaves a tab where the ✕ was.
import type { ComponentChildren, RefObject } from 'preact'
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'preact/hooks'
import { cancelCapture, finishPoint, startPoint, startRecord, stopRecord } from '../capture/controller.ts'
import { MAX_CAPTURES } from '../capture/tokens.ts'
import { act } from '../report.ts'
import type { AppState } from '../state.ts'
import { minimise, setHidden, trigger } from '../trigger.ts'
import { attachMotion } from '../triggers/motion.ts'
import { requestMotionPermission } from '../triggers/motion-permission.ts'
import { formatClock } from './capture-info.ts'
import { Drawer } from './Drawer.tsx'
import { GripIcon, Icon, StateIcon } from './icons.tsx'
import { hasDraft, look, lookName } from './look.ts'
import { dragTo, isNarrow, isSide, loadPlace, nudge, savePlace, shown, type Kind, type Place, type View } from './place.ts'
import { useAppState } from './state-hook.ts'

const DRAG_THRESHOLD = 5
const GLIDE_MS = 180

/** The page's size, and the bar's lengths from its styles, which depend on the pointer. */
function readView(host: Element): View {
  const styles = getComputedStyle(host)
  const length = (name: string) => parseFloat(styles.getPropertyValue(`--nt-bar-${name}`)) || 0
  return { w: document.documentElement.clientWidth || window.innerWidth, h: window.innerHeight, bar: length('width'), side: length('side'), mode: length('mode') }
}

/** The size of the page, the kind of pointer, and whether it is online; follows them all. */
function useSurroundings(host: Element): { view: View; online: boolean } {
  const [, changed] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const events = ['resize', 'online', 'offline']
    for (const name of events) window.addEventListener(name, changed)
    const touch = matchMedia('(pointer: coarse)')
    touch.addEventListener('change', changed)
    return () => {
      touch.removeEventListener('change', changed)
      for (const name of events) window.removeEventListener(name, changed)
    }
  }, [])
  return { view: readView(host), online: navigator.onLine !== false }
}

/** Nothing in particular has focus, or it is on something of ours that just went away. */
function focusIsLost(dock: HTMLElement): boolean {
  const root = dock.getRootNode() as ShadowRoot
  const active = document.activeElement
  return !active || active === document.body || (active === root.host && !root.activeElement)
}

export function Dock({ host, shakeThreshold }: { host: Element; shakeThreshold: () => number | undefined }) {
  const state = useAppState()
  const { view, online } = useSurroundings(host)
  const [place, setPlace] = useState<Place>(loadPlace)
  const [lifted, setLifted] = useState(false)
  const [size, setSize] = useState(0)
  const dock = useRef<HTMLElement>(null)
  const head = useRef<HTMLDivElement>(null)
  /** The title, or the tab: what takes focus when the drawer goes away. */
  const anchor = useRef<HTMLButtonElement>(null)
  const moved = useRef(false)
  const before = useRef<{ edge: string; kind: Kind; x: number; y: number } | null>(null)

  const kind: Kind = state.captureMode ? 'mode' : state.hidden ? 'tab' : 'bar'
  const open = kind === 'bar' && state.open
  const measured = kind === 'bar' ? undefined : size || undefined
  const at = shown(place, view, kind, measured)
  const side = isSide(at.edge)
  const narrow = isNarrow(view)
  const seen = look({ ...state, online })
  const name = lookName({ ...state, online })

  // The open drawer on a side is moved up when it would reach below the page; its bar stays where it was.
  const low = open && side ? Math.min(at.low, Math.max(0, view.h - Math.max(view.side, size))) : at.low
  useLayoutEffect(() => {
    const el = dock.current
    if (!el) return
    const measure = () => {
      const { width, height } = el.getBoundingClientRect()
      setSize(Math.ceil(kind === 'tab' ? Math.max(width, height) : height))
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [kind, open, side])

  // Around a corner it glides instead of jumping.
  useLayoutEffect(() => {
    const el = dock.current
    if (!el) return
    const box = el.getBoundingClientRect()
    const now = { edge: at.edge, kind, x: box.left + box.width / 2, y: box.top + box.height / 2 }
    const was = before.current
    before.current = now
    if (!was || was.edge === now.edge || was.kind !== kind || !el.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    el.animate([{ transform: `translate(${was.x - now.x}px, ${was.y - now.y}px)` }, { transform: 'none' }], { duration: GLIDE_MS, easing: 'ease-out' })
  })

  // Focus goes back to where it was when the drawer opened (a page element after the shortcut), or to the bar.
  const returnTo = useRef<Element | null>(null)
  const wasOpen = useRef(false)
  if (open && !wasOpen.current) returnTo.current = document.activeElement
  wasOpen.current = open
  const first = useRef(true)
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const el = dock.current
    if (!el || open || kind === 'mode' || !focusIsLost(el)) return
    const previous = returnTo.current
    returnTo.current = null
    if (previous instanceof HTMLElement && previous.isConnected && previous !== document.body && previous !== host) previous.focus()
    else anchor.current?.focus()
  }, [open, kind])

  const grab = (event: PointerEvent) => {
    const el = dock.current
    if (event.button !== 0 || !el) return
    const handle = event.currentTarget as HTMLElement
    // The bar decides the edge, not the whole open drawer.
    const box = (head.current ?? el).getBoundingClientRect()
    const drag = { from: at, cx: box.left + box.width / 2, cy: box.top + box.height / 2 }
    const { pointerId, clientX, clientY } = event
    let latest: Place | undefined
    moved.current = false
    try {
      handle.setPointerCapture(pointerId)
    } catch {
      // Without it a fast drag can lose the bar; still usable.
    }
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return
      const dx = e.clientX - clientX
      const dy = e.clientY - clientY
      if (!moved.current && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      moved.current = true
      latest = dragTo(drag, dx, dy, view, kind, measured)
      setLifted(true)
      setPlace(latest)
    }
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      setLifted(false)
      if (latest) savePlace(latest)
      // The click that ends a drag comes right after this.
      setTimeout(() => (moved.current = false), 0)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }

  const onGripKey = (event: KeyboardEvent) => {
    const next = nudge(at, event.key, view, kind, measured)
    if (!next) return
    event.preventDefault()
    setPlace(next)
    savePlace(next)
  }

  const show = () => {
    if (moved.current) return
    // Must run synchronously inside the click for iOS to show the prompt.
    requestMotionPermission(() => attachMotion(shakeThreshold))
    if (state.hidden) setHidden(false)
    else if (state.open) minimise()
    else trigger()
  }

  // What is typed here is not for the page (a game would act on it). Only Nooted's own shortcut gets out.
  const keepKeys = (event: KeyboardEvent) => {
    if (event.type === 'keydown' && event.key === 'Escape' && open) minimise()
    if (event.code !== 'Period' || !event.shiftKey || !(event.ctrlKey || event.metaKey)) event.stopPropagation()
  }

  const along = side ? { bottom: `${low}px` } : { right: `${narrow ? (kind === 'tab' ? 16 : 0) : at.right}px`, ...(narrow && kind !== 'tab' ? { left: '0' } : {}) }
  const shell = {
    class: `dock ${kind} ${at.edge}${side ? ' side' : ''}${narrow ? ' narrow' : ''}${open ? ' open' : ''}${lifted ? ' lifted' : ''}`,
    style: { [at.edge]: '0', ...along },
    onKeyDown: keepKeys,
    onKeyUp: keepKeys,
    onKeyPress: keepKeys,
  }
  const grip = (
    <button type="button" class="grip" aria-label="Move the bar with the arrow keys, or drag it" title="Drag to move" onPointerDown={grab} onKeyDown={onGripKey}>
      <GripIcon />
    </button>
  )

  if (kind === 'tab') {
    return (
      <section {...shell} ref={dock} aria-label="nooted" data-nooted-pending={state.pending}>
        <button type="button" class="tab-button" ref={anchor} aria-label={name} onPointerDown={grab} onClick={show}>
          {seen.icon ? <StateIcon icon={seen.icon} /> : hasDraft(state) && <Icon name="pencil" size={18} />}
          <span class="name">nooted</span>
        </button>
      </section>
    )
  }
  if (state.captureMode) {
    return (
      <section {...shell} ref={dock} aria-label="Capture">
        {grip}
        <CaptureMode mode={state.captureMode} />
      </section>
    )
  }

  const full = (state.draft?.captures.length ?? 0) >= MAX_CAPTURES
  return (
    <section {...shell} ref={dock} aria-label="nooted" data-nooted-pending={state.pending}>
      <div class="head" ref={head} style={open && side ? { bottom: `${at.low - low}px` } : undefined}>
        {grip}
        <button type="button" class="title" ref={anchor as RefObject<HTMLButtonElement>} aria-label={name} aria-expanded={open} onPointerDown={grab} onClick={show}>
          {seen.icon && <StateIcon icon={seen.icon} />}
          <strong>{seen.bar}</strong>
          {!narrow && !side && <span class="sub">{seen.sub}</span>}
        </button>
        {!open && seen.writing && (
          <>
            <span class="sep" aria-hidden="true" />
            <BarButton label="Screenshot" disabled={full} onClick={() => startPoint()}>
              <Icon name="screenshot" />
            </BarButton>
            <BarButton label="Record" disabled={full} onClick={() => startRecord()}>
              <Icon name="record" />
            </BarButton>
          </>
        )}
        {!open && seen.act && (
          <button type="button" class="act" onClick={() => act(seen.act!.action)}>
            <span>{seen.act.label}</span>
          </button>
        )}
        <BarButton label={open ? 'Minimise, and keep what you wrote' : 'Open'} title={open ? 'Minimise' : 'Open'} expanded={open} onClick={show}>
          <Icon name="chevron" class="turn" />
        </BarButton>
        <BarButton label="Hide, and keep what you wrote" title="Hide" onClick={() => setHidden(true)}>
          <Icon name="close" />
        </BarButton>
      </div>
      {open && <Drawer look={seen} />}
      {/* The drawer says this itself. */}
      {!open && (
        <span class="sr" role="status">
          {state.phase === 'write' ? '' : seen.bar}
        </span>
      )}
    </section>
  )
}

function BarButton(props: { label: string; title?: string; expanded?: boolean; disabled?: boolean; onClick: () => void; children: ComponentChildren }) {
  return (
    <button type="button" class="square" aria-label={props.label} title={props.title ?? props.label} aria-expanded={props.expanded} disabled={props.disabled} onClick={props.onClick}>
      {props.children}
    </button>
  )
}

function CaptureMode({ mode }: { mode: NonNullable<AppState['captureMode']> }) {
  return (
    <>
      <span class="say">
        {mode.kind === 'record' ? (
          <Elapsed since={mode.startedAt} />
        ) : (
          <>
            <strong>Tap what you mean</strong>
            <span class="muted" role="status">
              {mode.selected > 0 ? `${mode.selected} marked` : ''}
            </span>
          </>
        )}
      </span>
      <button type="button" class="button quiet" onClick={cancelCapture}>
        Cancel
      </button>
      {mode.kind === 'record' ? (
        <button type="button" class="button main" onClick={stopRecord}>
          <span class="stop" aria-hidden="true" />
          Stop
        </button>
      ) : (
        <button type="button" class="button main" onClick={finishPoint}>
          Done
        </button>
      )}
    </>
  )
}

function Elapsed({ since }: { since: number }) {
  const [, tick] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const id = setInterval(tick, 250)
    return () => clearInterval(id)
  }, [])
  return (
    <strong class="elapsed">
      <span class="rec-dot" aria-hidden="true" />
      Recording {formatClock(Math.floor((Date.now() - since) / 1000) * 1000)}
    </strong>
  )
}
