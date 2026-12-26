import type { Size } from './layout'

export type ToolImage = { base64: string; mime: string }
/**
 * A png on disk. `pending`: only the raw file is written, and `path` is that; it is converted once
 * something shows it. `ref`: a tool image's cache name, which its number in the registry goes by.
 */
export type Picture = { path: string; size: Size | null; generation: number; pending?: true; ref?: string }
export type Resolved = Picture | { error: string }

export const SOURCE_CACHE_MAX = 256
export const MEMO_MAX = 2048

/** A Map with a cap: when full, the least recently used entry goes; a get counts as a use. */
export class Lru<V> extends Map<string, V> {
  constructor(private readonly cap: number) {
    super()
  }

  override get(key: string): V | undefined {
    const value = super.get(key)
    if (value !== undefined) this.set(key, value)
    return value
  }

  override set(key: string, value: V): this {
    this.delete(key)
    super.set(key, value)
    if (this.size > this.cap) this.delete(this.keys().next().value as string)
    return this
  }
}

const cache = new Lru<Promise<Resolved>>(SOURCE_CACHE_MAX)

/** The images of finished tool calls (an empty array means none), by tool_use_id. */
export const memo = new Lru<{ picture: Resolved; label: string }[]>(MEMO_MAX)

/** Files this session wrote into the cache dir; /loupe clear and the keep-fresh touch only act on these. */
export const written = new Set<string>()

/** tool_use_ids that produced images; /loupe clear moves them into clearedIds, so later redraws neither write files nor add entries. */
export const usedIds = new Lru<true>(MEMO_MAX)
export const clearedIds = new Lru<true>(MEMO_MAX)

/** Paths an AssistantMessage referenced with ![](path); /loupe clear never deletes these. */
export const referenced = new Lru<true>(MEMO_MAX)

/** Collapses //, . and .., and treats macOS /private/{var,tmp,etc} as the same path, so different spellings compare equal. */
export function canonicalPath(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`.replace(/^\/private(?=\/(var|tmp|etc)(\/|$))/, '')
}

/** For /loupe clear: drops this session's image state but keeps clearedIds and referenced. */
export function clearSourceCache(): void {
  for (const known of [usedIds, cache, memo, written]) known.clear()
}

export function resetSourceCache(): void {
  clearSourceCache()
  clearedIds.clear()
  referenced.clear()
}

/** The answer kept for a key, else worked out now; an error is dropped unless keepErrors, so the next draw tries again. */
export function once(key: string, work: () => Promise<Resolved>, keepErrors = false): Promise<Resolved> {
  const known = cache.get(key)
  if (known) return known
  const made = work()
  cache.set(key, made)
  void made.then(r => {
    if ('error' in r && !keepErrors && cache.get(key) === made) cache.delete(key)
  })
  return made
}

type ImageBlock = {
  type?: unknown
  file?: { base64?: unknown; type?: unknown }
  data?: unknown
  mimeType?: unknown
  source?: { data?: unknown; media_type?: unknown }
  content?: unknown
}

/** The images in a tool's output, in the shapes of Read, MCP and the Anthropic API, nested in arrays and `content`. */
export function toolImages(output: unknown, depth = 0): ToolImage[] {
  if (depth > 4 || output === null || typeof output !== 'object') return []
  if (Array.isArray(output)) return output.flatMap(o => toolImages(o, depth + 1))
  const o = output as ImageBlock
  if (o.type !== 'image') return toolImages(o.content, depth + 1)
  const { file, source } = o
  const base64 = file?.base64 ?? o.data ?? source?.data
  const mime = file?.type ?? o.mimeType ?? source?.media_type
  return typeof base64 === 'string' && base64 !== '' ? [{ base64, mime: typeof mime === 'string' ? mime : 'image/png' }] : []
}

/** FNV-1a, for file names. */
export function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}
