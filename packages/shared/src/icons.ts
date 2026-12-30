/** One set of line icons as plain data, so React (console) and Preact (report bar) draw the same ones. */
export interface IconData {
  /** The square viewBox's size; also the size it is drawn at by default. */
  size: number
  stroke: number
  paths: string[]
  /** [cx, cy, r] */
  circles?: [number, number, number][]
}

export const ICONS = {
  search: { size: 18, stroke: 1.5, paths: ['M12.2 12.2 15.5 15.5'], circles: [[8, 8, 5.5]] },
  settings: { size: 18, stroke: 1.5, paths: ['M2 5H9M13 5H16M2 13H5M9 13H16'], circles: [[11, 5, 2], [7, 13, 2]] },
  menu: { size: 20, stroke: 1.6, paths: ['M3 6H17M3 14H12'] },
  chevron: { size: 16, stroke: 1.8, paths: ['M4 6 8 10 12 6'] },
  external: { size: 16, stroke: 1.6, paths: ['M9 3H13V7M13 3 7.5 8.5M11 9.5V13H3V5H6.5'] },
  copy: { size: 16, stroke: 1.5, paths: ['M6 6H13V13H6ZM10 6V3H3V10H6'] },
  plus: { size: 20, stroke: 1.6, paths: ['M10 4V16M4 10H16'] },
  more: { size: 20, stroke: 2.6, paths: ['M4 10h.01M10 10h.01M16 10h.01'] },
  code: { size: 20, stroke: 2.4, paths: ['M7 5 3 10 7 15M13 5 17 10 13 15'] },
  check: { size: 18, stroke: 2, paths: ['M3 9.5 7 13.5 15 4.5'] },
  wait: { size: 18, stroke: 1.8, paths: ['M9 5V9L11.5 11'], circles: [[9, 9, 7]] },
  close: { size: 16, stroke: 1.8, paths: ['M4 4 12 12M12 4 4 12'] },
  pencil: { size: 16, stroke: 1.6, paths: ['M3 13 3.7 10.2 10.8 3.1 12.9 5.2 5.8 12.3ZM9.3 4.6 11.4 6.7'] },
  screenshot: { size: 18, stroke: 1.6, paths: ['M1.8 6.2A1.5 1.5 0 0 1 3.3 4.7H5.3L6.5 2.9H11.5L12.7 4.7H14.7A1.5 1.5 0 0 1 16.2 6.2V13.2A1.5 1.5 0 0 1 14.7 14.7H3.3A1.5 1.5 0 0 1 1.8 13.2Z'], circles: [[9, 9.5, 2.8]] },
  record: { size: 20, stroke: 1.6, paths: [], circles: [[10, 10, 7], [10, 10, 2.5]] },
  mic: { size: 20, stroke: 1.6, paths: ['M10 3A2.5 2.5 0 0 1 12.5 5.5V9.5A2.5 2.5 0 0 1 7.5 9.5V5.5A2.5 2.5 0 0 1 10 3ZM4.5 9.5A5.5 5.5 0 0 0 15.5 9.5M10 15V17.5'] },
  play: { size: 16, stroke: 1.6, paths: ['M5 3 13 8 5 13Z'] },
  pause: { size: 16, stroke: 1.8, paths: ['M5.5 3.5V12.5M10.5 3.5V12.5'] },
} as const satisfies Record<string, IconData>

export type IconName = keyof typeof ICONS
