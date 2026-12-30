// The shared line icons, and the few the bar has of its own (currentColor, aria-hidden).
import { ICONS, type IconData, type IconName } from '@nooted/shared/icons'
import type { LookIcon } from './look.ts'

export function Icon({ name, size = 20, class: extra }: { name: IconName; size?: number; class?: string }) {
  const icon: IconData = ICONS[name]
  return (
    <svg viewBox={`0 0 ${icon.size} ${icon.size}`} width={size} height={size} aria-hidden="true" class={`icon ${name}${extra ? ` ${extra}` : ''}`} style={{ strokeWidth: icon.stroke }}>
      {icon.paths.map((d) => (
        <path key={d} d={d} />
      ))}
      {icon.circles?.map(([cx, cy, r]) => (
        <circle key={r} cx={cx} cy={cy} r={r} />
      ))}
    </svg>
  )
}

export const GripIcon = () => (
  <svg viewBox="0 0 10 18" width="10" height="18" aria-hidden="true" class="dots">
    {[3, 9, 15].flatMap((y) => [2, 8].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.5" />))}
  </svg>
)

export function StateIcon({ icon }: { icon: LookIcon }) {
  if (icon === 'ok') return <Icon name="check" size={18} />
  if (icon === 'wait') return <Icon name="wait" size={18} />
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" class={`icon ${icon}`}>
      {icon === 'spin' ? (
        <>
          <circle cx="10" cy="10" r="8" class="track" />
          <path d="M10 2A8 8 0 0 1 18 10" />
        </>
      ) : (
        <>
          <path d="M10 2 18.5 17H1.5Z" class="sign" />
          <path d="M10 8V11.5M10 14.3V14.4" class="mark" />
        </>
      )}
    </svg>
  )
}

/** The neutral tile shown in place of a thumbnail when the player isn't available. */
export function PlaceholderTile({ demo, large }: { demo: boolean; large?: boolean }) {
  return (
    <div class={large ? 'frame placeholder tall' : 'frame thumb placeholder'} aria-hidden="true">
      <Icon name={demo ? 'record' : 'screenshot'} />
    </div>
  )
}
