// The few basic parts the page is made of. Behaviour comes from Base UI, looks from the shared tokens.
import type { ComponentProps, ReactNode } from 'react'
import { Menu } from '@base-ui/react/menu'
import { ICONS, type IconData, type IconName } from '@nooted/shared/icons'
import type { StatusIcon } from '@nooted/shared/request-status'

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')

export function Icon({ name, size, className }: { name: IconName; size?: number; className?: string }) {
  const icon: IconData = ICONS[name]
  return (
    <svg
      aria-hidden="true"
      width={size ?? icon.size}
      height={size ?? icon.size}
      viewBox={`0 0 ${icon.size} ${icon.size}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={icon.stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx('shrink-0', className)}
    >
      {icon.circles?.map(([cx, cy, r], i) => <circle key={i} cx={cx} cy={cy} r={r} />)}
      {icon.paths.map((d) => <path key={d} d={d} />)}
    </svg>
  )
}

export function AlertSign({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 20 20" className={cx('shrink-0', className)}>
      <path d="M10 1.5 19 17.5H1Z" className="fill-alert stroke-alert" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M10 7.5V11.5M10 14.3V14.5" className="stroke-alert-foreground" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

/** The sign in front of a status title. Every kind has its own shape, so none depends on its colour. */
export function StatusSign({ icon }: { icon: StatusIcon }) {
  switch (icon) {
    case 'turn':
      return <span aria-hidden="true" className="mt-[7px] size-2.5 shrink-0 rounded-full bg-turn" />
    case 'alert':
      return <AlertSign className="mt-0.5" />
    case 'spinner':
      return (
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-[3px] shrink-0 motion-safe:animate-spin">
          <circle cx="9" cy="9" r="7" className="stroke-border" />
          <path d="M9 2A7 7 0 0 1 16 9" />
        </svg>
      )
    case 'check':
      return <Icon name="check" className="mt-[3px]" />
    case 'wait':
      return <Icon name="wait" className="mt-[3px]" />
    default:
      return null
  }
}

const BUTTON = 'min-h-control rounded-button font-medium whitespace-nowrap'
const VARIANTS = {
  main: 'px-[15px] bg-primary text-primary-foreground hover:opacity-90',
  outline: 'px-[15px] border border-solid border-muted-foreground hover:bg-accent',
  quiet: 'px-3 hover:bg-accent',
}

/**
 * `blocked` keeps the button focusable (a screen reader can find it, and `aria-describedby` says why), but it does nothing.
 */
export function Button({
  variant = 'outline',
  blocked,
  className,
  onClick,
  ...props
}: ComponentProps<'button'> & { variant?: keyof typeof VARIANTS; blocked?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      aria-disabled={blocked || undefined}
      onClick={blocked ? (e) => e.preventDefault() : onClick}
      className={cx(
        BUTTON,
        blocked ? cx('cursor-not-allowed text-muted-foreground', variant === 'quiet' ? 'px-3' : 'border border-dashed border-border px-[15px]') : VARIANTS[variant],
        className,
      )}
    />
  )
}

export const menuPopup = 'nt z-10 box-border rounded-menu border border-solid border-border bg-card p-1.5 shadow-[0_12px_32px_rgb(0_0_0/0.28)] outline-none'
export const menuItem = 'flex min-h-control w-full cursor-pointer select-none items-center gap-2.5 rounded-option px-3 py-1.5 outline-none data-highlighted:bg-accent data-disabled:cursor-not-allowed data-disabled:text-muted-foreground'

/** A main button with one more choice behind a caret. Not modal, so a click in the box around it focuses the field at once. */
export function SplitButton({
  children,
  onClick,
  disabled,
  moreLabel,
  item,
  ...props
}: Omit<ComponentProps<'button'>, 'onClick'> & {
  onClick: () => void
  moreLabel: string
  item: { label: string; note: string; onSelect: () => void; disabled?: boolean; testId?: string }
}) {
  return (
    <div className="flex gap-0.5 max-[760px]:flex-1">
      <button
        type="button"
        {...props}
        disabled={disabled}
        onClick={onClick}
        className={cx(BUTTON, VARIANTS.main, 'rounded-r-mark pr-[13px] disabled:opacity-60 max-[760px]:flex-1')}
      >
        {children}
      </button>
      <Menu.Root modal={false}>
        <Menu.Trigger aria-label={moreLabel} disabled={disabled} className="flex min-h-control w-control shrink-0 items-center justify-center rounded-button rounded-l-mark bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-60">
          <Icon name="chevron" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={8} align="end" className="z-10">
            <Menu.Popup className={cx(menuPopup, 'w-[290px] max-w-[calc(100vw-16px)]')}>
              <Menu.Item disabled={item.disabled} onClick={item.onSelect} data-testid={item.testId} className={cx(menuItem, 'flex-col items-start! gap-0!')}>
                <span className="block font-medium">{item.label}</span>
                <span className="block text-small text-muted-foreground">{item.note}</span>
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  )
}

export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2.5 px-1 text-second">
      <AlertSign size={16} className="mt-0.5" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  )
}

/** The agent's square mark; people have none, so the two are never mixed up. */
export function AgentMark() {
  return (
    <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-row bg-foreground text-background">
      <Icon name="code" size={16} />
    </span>
  )
}
