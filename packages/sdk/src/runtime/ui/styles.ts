// Styles for the shadow root. Every control is styled explicitly: nothing is inherited from the page (the host
// sets `all: initial`, and the page's own CSS cannot reach into the shadow tree). Colours and corners are the
// tokens shared with the console; the bar floats on someone else's page, so its surface is a little lighter in
// the dark.
import tokens from '@nooted/shared/tokens.css?inline'

export const css = `${tokens}
:host { all: initial; --bg: #ffffff; --soft: #f1f1f1; --line: #dadada; --muted: #636363; }
/* The bar's own sizes, by pointer and not by width. Dock.tsx reads the --nt-bar- ones, so they are written only here. */
:host { --nt-bar-width: 420px; --nt-bar-side: 352px; --nt-bar-mode: 176px; --bar: 49px; --side: 50px; --square: 40px; --control: 36px; --act: 32px; --main: 38px; --mode-side: 176px; --body: 14px; --second: 13px; --small: 12px; --lead: 15px; }
@media (pointer: coarse) { :host { --nt-bar-side: 392px; --bar: 56px; --side: 58px; --square: 48px; --control: 44px; --act: 40px; --main: 48px; --mode-side: 190px; --body: 16px; --second: 15px; --small: 14px; --lead: 17px; } }
@media (prefers-color-scheme: dark) { :host { --bg: #1c1c1c; --soft: #2c2c2c; --line: #3b3b3b; --muted: #ababab; } }
*, *::before, *::after { box-sizing: border-box; }
button { all: unset; box-sizing: border-box; cursor: pointer; -webkit-tap-highlight-color: transparent; }
button:focus-visible, .row-main:focus-visible { outline: 2px solid var(--nt-text); outline-offset: -2px; }
.button:focus-visible, .act:focus-visible { outline-offset: 2px; }
button[disabled] { opacity: .45; cursor: not-allowed; }
p, ul { margin: 0; padding: 0; list-style: none; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.muted { color: var(--muted); }

.icon { flex: none; fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 2; }
.icon.record circle + circle, .icon.play { fill: currentColor; }
.icon.spin { animation: nooted-spin 1s linear infinite; }
.icon .track { stroke: var(--line); }
.icon .sign { fill: var(--nt-alert); stroke: var(--nt-alert); }
.icon .mark { stroke: var(--bg); }
.dots { fill: currentColor; }

.dock { position: fixed; pointer-events: auto; display: flex; background: var(--bg); color: var(--nt-text); border: 1px solid var(--line); box-shadow: 0 10px 36px rgba(0,0,0,.28); font: 400 var(--body)/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; text-align: left; transition: margin .15s ease-out, border-radius .15s ease-out; -webkit-text-size-adjust: none; }
.dock strong { font-weight: 600; }
.dock.bottom { border-bottom: 0; border-radius: var(--nt-r-bar) var(--nt-r-bar) 0 0; }
.dock.top { border-top: 0; border-radius: 0 0 var(--nt-r-bar) var(--nt-r-bar); }
.dock.right { border-right: 0; border-radius: var(--nt-r-bar) 0 0 var(--nt-r-bar); }
.dock.left { border-left: 0; border-radius: 0 var(--nt-r-bar) var(--nt-r-bar) 0; }
.dock.lifted { border: 1px solid var(--line); border-radius: var(--nt-r-bar); }
.dock.lifted, .dock.lifted * { cursor: grabbing; }
.dock.lifted.bottom { margin-bottom: 8px; }
.dock.lifted.top { margin-top: 8px; }
.dock.lifted.left { margin-left: 8px; }
.dock.lifted.right { margin-right: 8px; }

.dock.bar { width: var(--nt-bar-width); flex-direction: column; max-height: calc(100vh - 8px); max-height: calc(100dvh - 8px); }
.dock.bar.bottom { flex-direction: column-reverse; }
.head { flex: none; height: calc(var(--bar) - 1px); padding: 0 6px; display: flex; align-items: center; }
.grip, .title, .tab-button { touch-action: none; user-select: none; -webkit-user-select: none; }
.grip { flex: none; width: 24px; height: var(--square); border-radius: 10px; color: var(--muted); display: flex; align-items: center; justify-content: center; cursor: grab; }
.title { flex: 1 1 0; min-width: 0; height: var(--square); padding: 0 12px 0 6px; border-radius: 14px; display: flex; align-items: center; gap: 10px; }
.title strong { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
.sep { flex: none; width: 1px; height: 22px; margin: 0 4px; background: var(--line); }
.square { flex: none; width: var(--square); height: var(--square); border-radius: 14px; display: flex; align-items: center; justify-content: center; }
.act { flex: none; min-height: var(--act); margin-right: 4px; padding: 0 14px; border-radius: 20px; background: var(--nt-main); color: var(--nt-main-ink); font-weight: 600; display: flex; align-items: center; justify-content: center; white-space: nowrap; }
.bottom:not(.open) .turn, .top.open .turn { transform: rotate(180deg); }
.right:not(.open) .turn, .left.open .turn { transform: rotate(90deg); }
.left:not(.open) .turn, .right.open .turn { transform: rotate(-90deg); }

.dock.tab { border-radius: 22px; }
.tab-button { min-height: calc(var(--control) - 1px); padding: 0 14px; display: flex; align-items: center; gap: 10px; font-weight: 600; letter-spacing: -.02em; border-radius: var(--nt-r-bar); }
.dock.tab.bottom { border-radius: var(--nt-r-bar) var(--nt-r-bar) 0 0; }
.dock.tab.top { border-radius: 0 0 var(--nt-r-bar) var(--nt-r-bar); }
.dock.tab.right { border-radius: var(--nt-r-bar) 0 0 var(--nt-r-bar); }
.dock.tab.left { border-radius: 0 var(--nt-r-bar) var(--nt-r-bar) 0; }
.dock.tab.lifted { border-radius: var(--nt-r-bar); }

.dock.mode { width: var(--nt-bar-width); min-height: var(--bar); padding: 3px 8px 3px 6px; align-items: center; gap: 4px; }
.say { flex: 1 1 0; min-width: 0; line-height: 1.25; }
.say strong { display: block; }
.say .muted { display: block; font-size: var(--small); }
.say .muted:empty { display: none; }
.say .elapsed { display: flex; align-items: center; gap: 10px; font-variant-numeric: tabular-nums; }
.rec-dot { flex: none; width: 10px; height: 10px; border-radius: 50%; background: #e5383b; animation: nooted-pulse 1.2s ease-in-out infinite; }
.stop { width: 11px; height: 11px; border-radius: 2px; background: currentColor; }

.button { flex: none; min-height: var(--control); padding: 0 14px; border-radius: var(--nt-r-button); display: flex; align-items: center; justify-content: center; gap: 8px; font-weight: 500; text-align: center; }
.button.main { padding: 0 20px; background: var(--nt-main); color: var(--nt-main-ink); font-weight: 600; }
.button.wide { min-height: var(--main); border-radius: var(--nt-r-main); }
.button.line { border: 1px solid var(--muted); }
.round { flex: none; width: var(--control); height: var(--control); border-radius: 50%; display: flex; align-items: center; justify-content: center; }

.body { min-height: 0; padding: 14px 14px 4px; display: flex; flex-direction: column; gap: 12px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; }
.body:focus { outline: none; }
.dock.top .body { padding: 4px 14px 14px; }
form { display: flex; flex-direction: column; gap: 12px; margin: 0; }
.box { border: 1px solid var(--line); border-radius: var(--nt-r-bar); padding: 10px 6px 4px 12px; display: flex; flex-direction: column; gap: 6px; cursor: text; }
.box:focus-within { border-color: var(--muted); }
.box label { font-weight: 600; cursor: text; }
textarea { all: unset; box-sizing: border-box; display: block; width: 100%; min-height: calc(2 * 1.45em); max-height: 40vh; field-sizing: content; padding-right: 6px; white-space: pre-wrap; overflow-wrap: anywhere; overflow-y: auto; cursor: text; color: var(--nt-text); }
textarea::placeholder { color: var(--muted); opacity: 1; }
.tools { display: flex; gap: 2px; margin-left: -8px; }
.tool { min-height: var(--control); padding: 0 10px; border-radius: var(--nt-r-button); font-size: var(--second); font-weight: 500; display: flex; align-items: center; gap: 7px; white-space: nowrap; }
.mic { margin-left: auto; }
.mic.on { background: #e5383b; color: #ffffff; }
.message { padding: 4px 6px; display: flex; gap: 10px; }
.message > .icon { margin-top: 3px; }
.message strong { display: block; font-size: var(--lead); }
.note-line { padding: 0 6px; font-size: var(--small); color: var(--muted); overflow-wrap: anywhere; }
.note-line.alert { color: var(--nt-alert); }

.rows { padding-left: 6px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.row { display: flex; align-items: center; gap: 4px; min-width: 0; }
.row-main { flex: 1 1 0; min-width: 0; min-height: var(--control); display: flex; align-items: center; gap: 12px; border-radius: 10px; cursor: pointer; }
.row-text { flex: 1 1 0; min-width: 0; }
.row-line1, .row-line2 { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-line2 { font-size: var(--small); color: var(--muted); }

.dock.side.bar { width: var(--side); height: var(--nt-bar-side); }
.side .head { position: absolute; bottom: 0; width: calc(var(--side) - 1px); height: calc(var(--nt-bar-side) - 2px); padding: 6px 4px; flex-direction: column; }
.right .head { right: 0; }
.left .head { left: 0; }
.side .grip { width: var(--square); height: 28px; }
.side .grip svg { transform: rotate(90deg); }
.side .title { width: var(--square); height: auto; min-height: 0; padding: 4px 0; flex-direction: column; }
.side .title strong, .side.tab .name { writing-mode: vertical-rl; }
.side .title strong { max-height: 100%; }
.left .title strong, .left.tab .name, .left .act span { transform: rotate(180deg); }
.side .sep { width: 28px; height: 1px; margin: 2px 0; }
.side .act { width: calc(var(--square) - 6px); min-height: 0; padding: 16px 0; margin: 0 0 6px; writing-mode: vertical-rl; }
.dock.side.bar.open { width: calc(var(--nt-bar-width) + var(--side)); height: auto; min-height: var(--nt-bar-side); }
.dock.side.open::before { content: ''; position: absolute; top: 0; bottom: 0; width: 1px; background: var(--line); }
.dock.right.open::before { right: calc(var(--side) - 1px); }
.dock.left.open::before { left: calc(var(--side) - 1px); }
.dock.right .body { padding: 18px calc(var(--side) + 18px) 18px 18px; }
.dock.left .body { padding: 18px 18px 18px calc(var(--side) + 18px); }
.dock.side.tab { width: var(--control); }
.side .tab-button { width: calc(var(--control) - 1px); padding: 16px 0; flex-direction: column; justify-content: center; }
.dock.side.mode { width: var(--mode-side); min-height: var(--nt-bar-mode); padding: 4px 10px 10px; flex-direction: column; align-items: stretch; gap: 6px; }
.side.mode .grip { align-self: center; }
.side.mode .say { flex: 1 0 auto; padding: 0 6px 6px; text-align: center; }
.side.mode .elapsed { justify-content: center; }

.dock.narrow.bar, .dock.narrow.mode { width: auto; border-left: 0; border-right: 0; }
.dock.narrow.top { padding-top: env(safe-area-inset-top, 0px); }
.dock.narrow.bottom { padding-bottom: env(safe-area-inset-bottom, 0px); }
.narrow .title { padding: 0 2px; }
.narrow .sep { margin: 0 2px; }
.dock.narrow.mode { padding-left: 4px; padding-right: 4px; }
@media (max-width: 380px) { .square { width: min(var(--square), 44px); } .title { padding-right: 4px; } .tool { padding: 0 8px; } .mode .button { padding: 0 12px; } .head { padding: 0 2px; } }

.cp { min-width: 0; flex: none; }
.frame { position: relative; overflow: hidden; min-width: 0; background: var(--soft); border-radius: 10px; isolation: isolate; }
.frame::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--line); pointer-events: none; }
.frame.thumb { width: 64px; height: 42px; flex: none; }
.frame.placeholder { display: flex; align-items: center; justify-content: center; color: var(--muted); }
.frame.placeholder.tall { height: 160px; }
.cp-player { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
.cp-player .replayer-wrapper { transform-origin: 0 0; }
.frame.thumb .replayer-mouse, .frame.thumb .replayer-mouse-tail, .cp:not(.playing) .replayer-mouse { display: none; }
.cp-marks { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.cp-mark { position: absolute; border: 2px solid #ffffff; outline: 2px solid #171717; border-radius: var(--nt-r-mark); }
.thumb .cp-mark { border-width: 1px; outline-width: 1px; border-radius: 3px; }
.tile-play { position: absolute; left: 50%; top: 50%; width: 24px; height: 24px; margin: -12px 0 0 -12px; border-radius: 50%; background: #171717; }
.tile-play svg { display: block; fill: #ffffff; }

.large { all: unset; }
.large:not([open]) { display: none; }
.large[open] { position: fixed; inset: 0; margin: auto; width: min(960px, calc(100vw - 32px)); height: fit-content; max-height: calc(100vh - 32px); overflow: auto; pointer-events: auto; background: var(--bg); color: var(--nt-text); border: 1px solid var(--line); border-radius: var(--nt-r-box); font: 400 var(--body)/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
.large::backdrop { background: rgba(0,0,0,.6); }
.large-inner { padding: 8px 14px 14px; }
.large-head { display: flex; align-items: center; gap: 8px; min-width: 0; margin: 0 -8px 8px 4px; }
.large-title { flex: 1 1 0; min-width: 0; font-weight: 600; font-size: var(--lead); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.large .frame { width: 100%; border-radius: var(--nt-r-option); }
.large-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 14px; min-width: 0; }
.foot-note { margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--small); color: var(--muted); }

.hl-layer { position: fixed; inset: 0; pointer-events: none; }
.hl { position: fixed; pointer-events: none; border: 3px solid #ffffff; outline: 2px solid #171717; border-radius: 10px; }
.hl.hover { border-style: dashed; border-width: 2px; }
.hl-name { position: absolute; left: -5px; top: 100%; margin-top: 7px; padding: 3px 10px; border-radius: 12px; background: #171717; color: #ffffff; font: 600 14px/1.4 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; white-space: nowrap; }
.hl-name.above { top: auto; bottom: 100%; margin: 0 0 7px; }

@keyframes nooted-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .3; } }
@keyframes nooted-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dock { transition: none; } .rec-dot, .icon.spin { animation: none; } }
`
