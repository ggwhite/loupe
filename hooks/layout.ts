export type Size = { width: number; height: number }
export type Cells = { columns: number; rows: number }

export const FALLBACK: Size = { width: 16, height: 10 }
// A terminal cell is about twice as tall as it is wide.
const CELL_ASPECT = 2
const MAX_CELLS = 255
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic)$/i
const MD_IMAGE = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(path)
}

export const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n))

/** Absolute image paths a markdown text embeds, in order, without repeats. */
export function parseImageRefs(text: string, home: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(MD_IMAGE)) {
    let path = m[1] ?? m[2] ?? ''
    if (path.startsWith('file://')) {
      try {
        path = decodeURI(path.slice('file://'.length))
      } catch {
        continue
      }
    } else if (path.startsWith('~/')) path = home + path.slice(1)
    if (!path.startsWith('/') || !isImagePath(path) || out.includes(path)) continue
    out.push(path)
  }
  return out
}

/** Width and height from a PNG's IHDR chunk, or null when the bytes aren't a PNG. */
export function pngSize(base64: string): Size | null {
  // The 8 signature bytes and the zero that starts the IHDR's length.
  if (!base64.startsWith('iVBORw0KGgoA')) return null
  try {
    const head = Uint8Array.from(atob(base64.slice(0, 32)), ch => ch.charCodeAt(0))
    const view = new DataView(head.buffer)
    return { width: view.getUint32(16), height: view.getUint32(20) }
  } catch {
    return null // cut short, or not base64
  }
}

/** The largest box of cells within the limits that keeps the picture's shape. */
export function fitCells(size: Size | null, maxColumns: number, maxRows: number, minColumns = 1): Cells {
  const s = size && size.width > 0 && size.height > 0 ? size : FALLBACK
  const perRow = (s.width * CELL_ASPECT) / s.height
  const colCap = clamp(maxColumns, 1, MAX_CELLS)
  const rowCap = clamp(maxRows, 1, MAX_CELLS)
  const isWide = Math.round(rowCap * perRow) > colCap
  const columns = isWide ? colCap : Math.round(rowCap * perRow)
  const rows = isWide ? Math.round(colCap / perRow) : rowCap
  return { columns: Math.min(colCap, Math.max(minColumns, columns, 1)), rows: clamp(rows, 1, rowCap) }
}

export const ZOOM_LEVELS = [1, 2, 3, 4, 6, 8] as const

/** A rectangle of image pixels. */
export type Crop = { x: number; y: number; width: number; height: number }
/** What the viewer shows: a zoom level and the centre of the crop, in image pixels. */
export type View = { level: number; cx: number; cy: number }
export type ViewKey = 'in' | 'out' | 'fit' | 'toggle' | 'up' | 'down' | 'left' | 'right'

/**
 * The image pixels shown at a zoom level in a box of cells: the box's shape at
 * that many times the fit scale, centred on (cx, cy) and kept inside the image.
 */
export function cropAt(size: Size, box: Cells, level: number, cx: number, cy: number): Crop {
  const boxWidth = Math.max(1, box.columns)
  const boxHeight = Math.max(1, box.rows) * CELL_ASPECT
  // Box units (a cell's width) per image pixel when the whole image fits.
  const fit = Math.min(boxWidth / size.width, boxHeight / size.height)
  const width = clamp(Math.round(boxWidth / (fit * level)), 1, size.width)
  const height = clamp(Math.round(boxHeight / (fit * level)), 1, size.height)
  return {
    x: clamp(Math.round(cx - width / 2), 0, size.width - width),
    y: clamp(Math.round(cy - height / 2), 0, size.height - height),
    width,
    height,
  }
}

/** The deepest level whose crop still has at least one image pixel per cell, across and down. */
export function maxZoom(size: Size, box: Cells): number {
  let max: number = ZOOM_LEVELS[0]
  for (const level of ZOOM_LEVELS) {
    const c = cropAt(size, box, level, size.width / 2, size.height / 2)
    if (c.width < Math.min(size.width, box.columns) || c.height < Math.min(size.height, box.rows)) break
    max = level
  }
  return max
}

/** How far each pan key moves the centre, as a share of the visible area. */
const PAN = { left: [-0.5, 0], right: [0.5, 0], up: [0, -0.5], down: [0, 0.5] } as const

/** The view after a key: zoom in or out a level, fit, toggle 2x at the centre, or pan half the visible area. */
export function nextView(size: Size, box: Cells, view: View, key: ViewKey): View {
  const max = maxZoom(size, box)
  const levels = ZOOM_LEVELS.filter(l => l <= max)
  const level = levels.filter(l => l <= view.level).at(-1) ?? 1
  const fit = { level: 1, cx: size.width / 2, cy: size.height / 2 }
  switch (key) {
    case 'fit':
      return fit
    case 'toggle':
      return level > 1 ? fit : max >= 2 ? { ...fit, level: 2 } : view
    case 'in':
      return { ...view, level: levels.find(l => l > level) ?? level }
    case 'out':
      return { ...view, level: levels.filter(l => l < level).at(-1) ?? 1 }
  }
  if (level === 1) return view
  const [dx, dy] = PAN[key]
  const now = cropAt(size, box, level, view.cx, view.cy)
  const moved = cropAt(size, box, level, now.x + now.width * (0.5 + dx), now.y + now.height * (0.5 + dy))
  return { level, cx: moved.x + moved.width / 2, cy: moved.y + moved.height / 2 }
}
