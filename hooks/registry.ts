import type { Picture } from './source'

/** An image of the session: its number and what it was called when it came. */
export type Item = Picture & { id: string; n: number; label: string }

const byId = new Map<string, Item>()

export function addItem(picture: Picture, label: string): Item {
  const id = picture.ref ?? `${picture.path}|${picture.generation}`
  const hit = byId.get(id)
  if (hit) {
    if (!picture.pending) settle(id, picture)
    return hit
  }
  const item = { ...picture, id, n: byId.size + 1, label }
  byId.set(id, item)
  return item
}

/** Once the raw file is converted to png, points the same number at the png. */
export function settle(id: string, { path, size, generation }: Picture): void {
  const item = byId.get(id)
  if (!item?.pending) return
  Object.assign(item, { path, size, generation })
  delete item.pending
}

/** Takes back an image that turned out not to convert; those after it move up a number. */
export function drop({ id }: Item): void {
  byId.delete(id)
  items().forEach((item, i) => (item.n = i + 1))
}

export function items(): readonly Item[] {
  return [...byId.values()]
}

export function resetRegistry(): void {
  byId.clear()
}
