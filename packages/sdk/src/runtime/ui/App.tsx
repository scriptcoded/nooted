import { Dock } from './Dock.tsx'
import { Highlights } from './Highlights.tsx'
import { hasDraft } from './look.ts'
import { useAppState } from './state-hook.ts'

export function App({ host, shakeThreshold }: { host: Element; shakeThreshold: () => number | undefined }) {
  const state = useAppState()
  // With `button: false` the bar still shows while there is something in it.
  const visible = state.button || state.previewMode || state.open || !!state.captureMode || state.phase !== 'write' || hasDraft(state)
  return (
    <>
      {state.captureMode?.kind === 'point' && <Highlights />}
      {visible && <Dock host={host} shakeThreshold={shakeThreshold} />}
    </>
  )
}
