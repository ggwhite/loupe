import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, RenderInput } from 'claude-code'

import type { Viewer } from '../types'
import { clamp, cropAt, fitCells, maxZoom, nextView, parseImageRefs, pngSize } from './layout'
import type { Crop, Size, ViewKey } from './layout'
import { addItem, drop, items, resetRegistry, settle } from './registry'
import type { Item } from './registry'
import { canonicalPath, clearSourceCache, clearedIds, hash, memo, once, referenced, toolImages, usedIds, written } from './source'
import type { Picture, Resolved, ToolImage } from './source'

export const PANE_ID = 'loupe'
const MAX_PER_MESSAGE = 8
const RUN_TIMEOUT_MS = 5000
const HOUR_MS = 60 * 60 * 1000
const PRUNE_AFTER_MINUTES = 24 * 60
const CHUNK = 100
const WRITE_EXTENSIONS = ['png', 'jpg', 'gif', 'webp', 'heic', 'bmp', 'tiff', 'svg', 'ico', 'img']
// $.fs.write takes at most 4 MiB; a longer image goes through a shell.
const FS_WRITE_MAX = 4 * 1024 * 1024
const PNG_HEADER_BYTES = 24
const LATEST = -1

// Limits of the thumbnails, in cells: one picture alone in a message, each of several, and in a tool's row.
const SINGLE = { columns: 80, rows: 20, minColumns: 6 }
const THUMB = { columns: 40, rows: 8, minColumns: 6 }
const ROW_THUMB = { columns: 8, rows: 2, minColumns: 2 }
const ROW_THUMBS = 3
const INDENT = 2
const GAP = 2
const ROW_INDENT = 5

// Rows of the viewer pane that are not the image: title, buttons, key hints and the gaps between them.
const PANE_CHROME_ROWS = 5
const PANE_PAD_X = 1
const PANE_MIN_ROWS = 12
// Narrower than this, the viewer leaves out its − and + buttons and their keys join the hint line.
const ZOOM_BUTTONS_MIN_COLUMNS = 40
type KeyButton = [hotkey: string, label: string, key: ViewKey]
const ZOOM_BUTTONS: KeyButton[] = [['o', '−', 'out'], ['i', '+', 'in']]
const ZOOM_HINTS: KeyButton[] = [['i', 'in', 'in'], ['o', 'out', 'out']]
// The key hint under the buttons: each a plain Button, since a hotkey needs one drawn.
const HINTS: KeyButton[] = [
  ['0', 'fit', 'fit'],
  ['z', '2×', 'toggle'],
  ['w', '↑', 'up'],
  ['a', '←', 'left'],
  ['s', '↓', 'down'],
  ['d', '→', 'right'],
]

export const viewer = atom({ plugin: 'loupe', key: 'viewer' } as const, { index: 0 } as Viewer)

type Found = { picture: Resolved; label: string }
type Site = RenderInput<'AssistantMessage' | 'ToolResult' | 'ToolGroup', 'terminal'>
type Viewport = { columns: number; rows?: number }

/** Where the session runs inside herdr: its pane and HOME, read at session.start; undefined outside herdr. */
let herdrAt: { pane: string; home: string | undefined } | undefined

let refresh: { cancel: () => void } | undefined

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const countImages = (n: number): string => `${n} ${n === 1 ? 'image' : 'images'}`
const works = (work: Promise<unknown>): Promise<boolean> => work.then(() => true, () => false)

// --- files ------------------------------------------------------------------------------

/** An environment variable's value; undefined when it is unset, empty or refused. */
const orUnset = (value: Promise<string | undefined>): Promise<string | undefined> => value.then(v => v || undefined, () => undefined)

async function cacheDir($: EngineInterface): Promise<string> {
  return `${(await orUnset($.env.get('TMPDIR')))?.replace(/\/+$/, '') || '/tmp'}/claude-loupe`
}

/** What a command prints, or null when it fails. */
async function run($: EngineInterface, argv: string[], stdin?: string): Promise<string | null> {
  const r = await $.process.run(argv, { timeoutMs: RUN_TIMEOUT_MS, ...(stdin !== undefined && { stdin }) }).catch(() => null)
  return r?.exitCode === 0 ? r.stdout : null
}

/** Runs a shell line that makes the file `out` in the cache dir ($1); `args` are $2 and on. */
async function make($: EngineInterface, out: string, line: string, args: string[], stdin?: string): Promise<boolean> {
  return track(out, run($, ['/bin/sh', '-c', `mkdir -p "$1" && ${line}`, 'sh', await cacheDir($), ...args], stdin).then(r => r !== null))
}

/** Notes a file being made, again once it is there: a /loupe clear in between forgets it. */
async function track(out: string, work: Promise<boolean>): Promise<boolean> {
  written.add(out)
  const isMade = await work
  written.add(out)
  return isMade
}

async function toPng($: EngineInterface, src: string, generation: number): Promise<Resolved> {
  const out = /\.png$/i.test(src) ? src : `${await cacheDir($)}/${hash(`${src}|${generation}`)}.png`
  if (out !== src && !(await make($, out, '/usr/bin/sips -s format png "$2" --out "$3" >/dev/null', [src, out]))) {
    return { error: `conversion failed: ${src}` }
  }
  const head = await $.fs.read(out, { as: 'bytes', length: PNG_HEADER_BYTES }).catch(() => null)
  return { path: out, size: head && pngSize(head.base64), generation }
}

/** Crops a png to those pixels into the cache dir, once per image and crop. */
function cropTo($: EngineInterface, item: Item, { x, y, width, height }: Crop): Promise<Resolved> {
  const key = `crop|${item.id}|${item.generation}|${x},${y},${width},${height}`
  return once(key, async () => {
    const out = `${await cacheDir($)}/crop-${hash(key)}.png`
    // sips takes an offset of 0 0 for none and cuts from the middle, so the corner is cut one pixel in, where there is room.
    const isCorner = x === 0 && y === 0
    const isFullWidth = width === item.size?.width
    const [top, left] = isCorner ? (isFullWidth ? [1, 0] : [0, 1]) : [y, x]
    const args = [height, width, top, left, item.path, out].map(String)
    const isMade = await make($, out, '/usr/bin/sips -c "$2" "$3" --cropOffset "$4" "$5" "$6" --out "$7" >/dev/null', args)
    return isMade ? { path: out, size: { width, height }, generation: item.generation } : { error: `crop failed: ${basename(item.label)}` }
  })
}

export async function resolveFile($: EngineInterface, path: string): Promise<Resolved> {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => null)
  if (stat?.kind !== 'file') return { error: `image not found: ${path}` }
  const generation = Math.floor(stat.mtimeMs)
  return once(`file|${path}|${generation}|${stat.size}`, () => toPng($, path, generation), true)
}

/** Converts an image written only as its raw file to png, once per file; its number then points at the png. */
async function convertPending($: EngineInterface, { path, ref }: Picture): Promise<Resolved> {
  const png = await once(`png|${path}`, () => toPng($, path, 0))
  if ('error' in png) return png
  if (ref !== undefined) settle(ref, png)
  return { ...png, ref }
}

async function writeToolImage($: EngineInterface, name: string, { base64, mime }: ToolImage): Promise<Resolved> {
  const subtype = mime.split('/')[1]?.split(/[+;]/)[0]?.toLowerCase().replace('jpeg', 'jpg') ?? 'png'
  const size = subtype === 'png' ? pngSize(base64) : null
  const ext = size !== null || (subtype !== 'png' && WRITE_EXTENSIONS.includes(subtype)) ? subtype : 'img'
  const path = `${await cacheDir($)}/${name}.${ext}`
  const isWritten = await (base64.length > FS_WRITE_MAX
    ? make($, path, '/usr/bin/base64 -D > "$2"', [path], base64)
    : track(path, works($.fs.write(path, { base64 }))))
  if (!isWritten) return { error: 'image write failed' }
  return { path, size, generation: 0, ref: `tool|${name}`, ...(size === null && { pending: true }) }
}

export async function resolveToolImage($: EngineInterface, key: string, image: ToolImage, isLazy = false): Promise<Resolved> {
  const name = key.replace(/[^A-Za-z0-9_-]/g, '_')
  const raw = await once(`tool|${name}`, () => writeToolImage($, name, image))
  return isLazy || 'error' in raw || !raw.pending ? raw : convertPending($, raw)
}

function resolveToolImages($: EngineInterface, id: string, images: ToolImage[], label: (i: number) => string, isLazy?: boolean): Promise<Found[]> {
  usedIds.set(id, true)
  return Promise.all(images.map(async (image, i) => ({ picture: await resolveToolImage($, `${id}-${i}`, image, isLazy), label: label(i) })))
}

export function pruneArgv(dir: string): string[] {
  const names = WRITE_EXTENSIONS.flatMap(ext => ['-o', '-iname', `*.${ext}`]).slice(1)
  return ['/usr/bin/find', dir, '-maxdepth', '1', '-type', 'f', '-mmin', `+${PRUNE_AFTER_MINUTES}`, '(', ...names, ')', '-delete']
}

/** Runs the argv prefix over this session's own files inside the cache dir, in chunks. */
async function onWritten($: EngineInterface, prefix: string[], paths: string[]): Promise<void> {
  const dir = await cacheDir($)
  const own = paths.filter(p => p.startsWith(`${dir}/`))
  for (let i = 0; i < own.length; i += CHUNK) await run($, [...prefix, ...own.slice(i, i + CHUNK)])
}

async function clearSession($: EngineInterface): Promise<number> {
  const count = items().length
  const isSpared = (path: string) => referenced.has(canonicalPath(path))
  const all = [...written]
  for (const id of usedIds.keys()) clearedIds.set(id, true)
  resetRegistry()
  clearSourceCache()
  for (const path of all.filter(isSpared)) written.add(path)
  await works(update($, viewer, v => ({ index: LATEST, epoch: (v.epoch ?? 0) + 1 })))
  await onWritten($, ['/bin/rm', '-f', '--'], all.filter(path => !isSpared(path)))
  return count
}

// --- the viewers ------------------------------------------------------------------------

const indexIn = (list: readonly Item[], index: number): number => (index === LATEST ? list.length - 1 : clamp(index, 0, list.length - 1))

/** One shell word, single-quoted. */
export function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`
}

/** The new pane's id in what `herdr pane split` prints. */
function paneId(answer: string | null): string | undefined {
  try {
    const id = (JSON.parse(answer ?? '') as { result?: { pane?: { pane_id?: unknown } } }).result?.pane?.pane_id
    return typeof id === 'string' && id !== '' ? id : undefined
  } catch {
    return undefined
  }
}

/**
 * Inside herdr, splits a pane off the session's, zooms it over the whole window and runs
 * bin/loupe-view in it on every image, at `index`. False, with no pane left behind, when
 * outside herdr or any step fails; /loupe then falls back to the in-Claude pane.
 */
export async function openFullscreen($: EngineInterface, index: number): Promise<boolean> {
  const list = items()
  if (herdrAt === undefined || !$.plugin.root || list.length === 0) return false
  // An image that cannot be converted goes in as its raw file: loupe-view says what is wrong with it.
  await Promise.all(list.filter(item => item.pending).map(item => convertPending($, item)))
  const paths = list.map(item => shellQuote(item.path)).join(' ')
  const line = `exec ${shellQuote(`${$.plugin.root}/bin/loupe-view`)} ${indexIn(list, index) + 1} ${paths}\n`
  const cwd = herdrAt.home === undefined ? [] : ['--cwd', herdrAt.home]
  const pane = paneId(await run($, ['herdr', 'pane', 'split', '--pane', herdrAt.pane, '--direction', 'right', '--focus', ...cwd]))
  if (pane === undefined) return false
  // herdr refuses a line over 1024 bytes while the new shell is still in canonical mode: the line goes in a script.
  const script = `${await cacheDir($)}/view/open-${pane.replace(/[^A-Za-z0-9_-]/g, '_')}.sh`
  const isOpen =
    (await works($.fs.write(script, line))) &&
    (await run($, ['herdr', 'pane', 'zoom', '--pane', pane, '--on'])) !== null &&
    (await run($, ['herdr', 'pane', 'run', pane, `sh ${shellQuote(script)}`])) !== null
  if (!isOpen) await run($, ['herdr', 'pane', 'close', pane])
  return isOpen
}

/** Opens the in-Claude pane, asking for the whole terminal: the engine trims it to what its layout can spare. */
export async function openViewer($: EngineInterface, index: number, { columns, rows = 40 }: Viewport = { columns: 100 }): Promise<boolean> {
  // Opened before any await, so it counts as answering the press and is placed at any width.
  const placed = works($.ui.open({ id: PANE_ID, title: 'Loupe', focus: true, closeOnEscape: true, rows: Math.max(PANE_MIN_ROWS, rows), columns }))
  return (await works(update($, viewer, () => ({ index })))) && placed
}

// --- drawing ----------------------------------------------------------------------------

/** Numbers what was found; the errors are what to say in place of the rest. */
function collect(found: Found[]): { added: Item[]; errors: string[] } {
  const added: Item[] = []
  const errors: string[] = []
  for (const { picture, label } of found) {
    if ('error' in picture) errors.push(picture.error)
    else added.push(addItem(picture, label))
  }
  return { added, errors }
}

type Limit = { columns: number; rows: number; minColumns?: number }

/** An Image of that png, as large as the limit allows, for an item of the list. */
const imageProps = (item: Item, { path, size, generation }: Picture, { columns, rows, minColumns }: Limit) => ({
  source: { file: path, format: 'png' as const, generation },
  ...fitCells(size, columns, rows, minColumns),
  alt: `[#${item.n} ${basename(item.label)}]`,
})

function drawOpenButton($: EngineInterface, e: Site, item: Item, label: string) {
  const { Button } = $.ui.resolve(e)
  return (
    <Button key={`open-${item.n}`} plain dimColor onPress={() => void openViewer($, item.n - 1, e.viewport)}>
      {label}
    </Button>
  )
}

function drawErrors($: EngineInterface, e: Site, errors: string[]) {
  const { Text } = $.ui.resolve(e)
  return errors.map((error, i) => <Text key={`error-${i}`} dimColor>{`[${error}]`}</Text>)
}

/** A tool's row with a strip of small thumbnails below. */
function drawRow($: EngineInterface, e: Site, found: Found[], row: RenderElement) {
  const { Box, Image, Text } = $.ui.resolve(e)
  const { added, errors } = collect(found)
  return (
    <Box flexDirection="column">
      {row}
      {added[0] && (
        <Box flexDirection="row" paddingLeft={ROW_INDENT} columnGap={1}>
          {added.slice(0, ROW_THUMBS).map(item => <Image key={`img-${item.n}`} {...imageProps(item, item, ROW_THUMB)} />)}
          <Box flexDirection="column" height={ROW_THUMB.rows} justifyContent="flex-end">
            <Box flexDirection="row" columnGap={1}>
              {added.length > ROW_THUMBS && <Text dimColor>{`+${added.length - ROW_THUMBS}`}</Text>}
              {drawOpenButton($, e, added[0], '⤢ ')}
            </Box>
          </Box>
        </Box>
      )}
      {errors.length > 0 && (
        <Box flexDirection="column" paddingLeft={ROW_INDENT}>
          {drawErrors($, e, errors)}
        </Box>
      )}
    </Box>
  )
}

/** A message with its images below: one alone large, several as thumbnails wrapped into rows. */
function drawThumbs($: EngineInterface, e: Site, found: Found[], message: RenderElement) {
  const { Box, Image } = $.ui.resolve(e)
  const { added, errors } = collect(found)
  const room = Math.max(THUMB.minColumns, (e.viewport?.columns ?? 80) - INDENT * 2)
  const max = found.length === 1 ? SINGLE : THUMB
  const limit = { ...max, columns: Math.min(max.columns, room) }
  const rows: Item[][] = []
  let width = Infinity
  for (const item of added) {
    const { columns } = fitCells(item.size, limit.columns, limit.rows, limit.minColumns)
    width += GAP + columns
    if (width > room) {
      rows.push([])
      width = columns
    }
    rows.at(-1)?.push(item)
  }
  return (
    <Box flexDirection="column">
      {message}
      <Box flexDirection="column" marginTop={1} paddingLeft={INDENT}>
        {rows.map((row, i) => (
          <Box key={`row-${i}`} flexDirection="row" columnGap={GAP}>
            {row.map(item => (
              <Box key={`tile-${item.n}`} flexDirection="column" alignItems={found.length === 1 ? 'flex-start' : 'center'}>
                <Image key={`img-${item.n}`} {...imageProps(item, item, limit)} />
                {drawOpenButton($, e, item, `⤢ view #${item.n}`)}
              </Box>
            ))}
          </Box>
        ))}
        {drawErrors($, e, errors)}
      </Box>
    </Box>
  )
}

type Call = { id: string; output: unknown; label: (i: number) => string; isRunning: boolean }

/** Draws the images of those tool calls, at most MAX_PER_MESSAGE in all, below the engine's row; undefined without any. */
async function drawCalls($: EngineInterface, e: Site, calls: Call[], row: () => Promise<RenderElement>) {
  let room = MAX_PER_MESSAGE
  const found = await Promise.all(
    calls.map(async ({ id, output, label, isRunning }): Promise<Found[]> => {
      if (room === 0 || clearedIds.get(id)) return []
      const known = memo.get(id)?.slice(0, room)
      const all = known ? [] : toolImages(output).slice(0, MAX_PER_MESSAGE)
      const images = all.slice(0, room)
      // Taken before anything is awaited, so the calls share the room in their order.
      room -= known?.length ?? images.length
      if (known) return known
      const made = images.length === 0 ? [] : await resolveToolImages($, id, images, label)
      const isWhole = images.length === all.length && made.every(f => !('error' in f.picture))
      if (!isRunning && output != null && isWhole) memo.set(id, made)
      return made
    }),
  )
  if (!found.some(f => f.length > 0)) return undefined
  const drawn = await row()
  // A /loupe clear while this waited: the images it dropped are not numbered again.
  return drawRow($, e, found.filter((_, i) => !clearedIds.get(calls[i]?.id ?? '')).flat(), drawn)
}

const inputPath = (input: unknown): string | undefined => {
  const path = (input as { file_path?: unknown } | null | undefined)?.file_path
  return typeof path === 'string' ? path : undefined
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    void cacheDir($).then(dir => run($, pruneArgv(dir)))
    const [inside, pane, home] = await Promise.all([$.env.get('HERDR_ENV'), $.env.get('HERDR_PANE_ID'), $.env.get('HOME')].map(orUnset))
    herdrAt = inside === '1' && pane ? { pane, home } : undefined
    refresh?.cancel()
    try {
      refresh = $.clock.every(HOUR_MS, () => void onWritten($, ['/usr/bin/touch', '-c', '--'], [...written]))
    } catch {}
    const description = 'Open the image viewer at the newest image; `clear` drops the images of this session'
    await works($.command.register({ name: 'loupe', description, immediate: true }))
    return next(e)
  })

  on('classic.SessionStart', async ($, e, next) => {
    if (e.source === 'startup' || e.source === 'clear' || e.source === 'resume') {
      resetRegistry()
      await works(update($, viewer, () => ({ index: LATEST })))
    }
    return next(e)
  })

  on('command.run', { command: 'loupe' }, async ($, e) => {
    if (e.args.trim() === 'clear') {
      const count = await clearSession($)
      return { text: count === 0 ? 'no images yet' : `cleared ${countImages(count)}` }
    }
    const count = items().length
    if (await openFullscreen($, LATEST)) return { text: `Loupe: ${countImages(count)}, full screen` }
    if (!(await openViewer($, LATEST, { columns: e.presentation.columns }))) return { text: '[could not open the viewer]' }
    return { text: count === 0 ? 'no images yet' : `Loupe: ${countImages(count)}` }
  })

  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    const images = toolImages(r.result).slice(0, MAX_PER_MESSAGE)
    if (images.length === 0) return r
    const id = e.tool_use_id
    const label = inputPath(e) ?? e.tool
    const found = await resolveToolImages($, id, images, () => label, true)
    if (clearedIds.get(id)) return r
    for (const item of collect(found).added) {
      // Claude doesn't wait for the conversion. A subagent's image is only converted once the viewer shows it.
      if (item.pending && e.agentId === undefined) void convertPending($, item).then(png => 'error' in png && drop(item))
    }
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const { Box, Button, Image, Text } = $.ui.resolve(e)
    const { index, zoom } = await read($, viewer).catch((): Viewer => ({ index: LATEST }))
    const list = items()
    const i = indexIn(list, index)
    const item = list[i]
    if (!item) return <Text dimColor>no images yet</Text>

    const converted = item.pending ? await convertPending($, item) : item
    const { size } = item
    const box = {
      columns: Math.max(1, e.props.bodyColumns - PANE_PAD_X * 2),
      rows: Math.max(1, e.props.scroll.bodyRows - PANE_CHROME_ROWS),
    }
    // A zoom belongs to one image: another one (h, l, a new newest) starts at fit.
    const view = zoom?.id === item.id ? zoom : { level: 1, cx: (size?.width ?? 0) / 2, cy: (size?.height ?? 0) / 2 }
    const level = size ? Math.min(view.level, maxZoom(size, box)) : 1
    const shown =
      'error' in converted ? converted
      : !(await $.fs.exists(item.path).catch(() => false)) ? { error: 'file deleted' }
      : size && level > 1 ? await cropTo($, item, cropAt(size, box, level, view.cx, view.cy))
      : converted

    const press = (key: ViewKey) => {
      if (size) void works(update($, viewer, v => ({ ...v, zoom: { id: item.id, ...nextView(size, box, v.zoom?.id === item.id ? v.zoom : view, key) } })))
    }
    const step = (by: number) => {
      const last = items().length - 1
      void works(update($, viewer, v => ({ index: clamp((v.index === LATEST ? last : v.index) + by, 0, last) })))
    }
    const keyButtons = (keys: KeyButton[], isPlain: boolean) =>
      keys.map(([hotkey, label, key]) => (
        <Button key={`key-${hotkey}`} {...(isPlain && { plain: true, dimColor: true })} hotkey={hotkey} onPress={() => press(key)}>
          {label}
        </Button>
      ))
    const isWide = e.props.bodyColumns >= ZOOM_BUTTONS_MIN_COLUMNS
    return (
      <Box flexDirection="column" alignItems="center" paddingX={PANE_PAD_X} rowGap={1}>
        <Text>
          <Text bold>{`${i + 1} of ${list.length}`}</Text>
          <Text dimColor>{` · ${level}× · ${basename(item.label)}`}</Text>
        </Text>
        {'error' in shown ? (
          <Text dimColor>{`[${shown.error}]`}</Text>
        ) : (
          <Image key={`view-${shown.path}`} {...imageProps(item, shown, box)} />
        )}
        <Box flexDirection="column" alignItems="center">
          <Box flexDirection="row" columnGap={2}>
            <Button hotkey="h" onPress={() => step(-1)}>‹</Button>
            <Button hotkey="l" onPress={() => step(1)}>›</Button>
            {isWide && keyButtons(ZOOM_BUTTONS, false)}
            {herdrAt !== undefined && <Button hotkey="f" onPress={() => void openFullscreen($, i)}>⛶ full</Button>}
            <Button hotkey="x" onPress={() => void works($.ui.close({ id: PANE_ID }))}>✕</Button>
          </Box>
          <Box flexDirection="row" columnGap={1}>
            {keyButtons(isWide ? HINTS : [...ZOOM_HINTS, ...HINTS], true)}
          </Box>
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || !e.props.text.includes('![')) return next(e)
    const paths = parseImageRefs(e.props.text, (await orUnset($.env.get('HOME'))) ?? '').slice(0, MAX_PER_MESSAGE)
    if (paths.length === 0) return next(e)
    for (const path of paths) referenced.set(canonicalPath(path), true)
    const found = await Promise.all(paths.map(async path => ({ picture: await resolveFile($, path), label: path })))
    return drawThumbs($, e, found, await next(e))
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const { tool_use_id: id, tool, output } = e.props
    return (await drawCalls($, e, [{ id, output, label: i => `${tool} ${i + 1}`, isRunning: false }], () => next(e))) ?? next(e)
  })

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const calls = e.props.calls.map(({ tool_use_id, tool, input, output, isRunning }, i) => ({
      id: tool_use_id ?? `${e.requestId}-${i}`,
      output,
      label: () => inputPath(input) ?? tool,
      isRunning,
    }))
    return (await drawCalls($, e, calls, () => next(e))) ?? next(e)
  })
}
