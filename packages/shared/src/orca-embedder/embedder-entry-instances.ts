// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

/** Parsed build item. Its plate may be unknown before plate assignment. */
export interface EntryItem {
  readonly objectId: string
  readonly plate: number | null
}

export interface EntryObject<Part> {
  readonly id: string
  readonly parts: readonly Part[]
}

export interface Entry<Item, Object, Mesh> {
  readonly item: Item
  readonly obj: Object
  readonly instance: number
  readonly meshes: readonly Mesh[]
}

/**
 * Build entries for one plate. `plateMesh` supplies an already transformed mesh
 * for each item and part, in the plate frame, as Package.plate_mesh does upstream.
 * Errors from the observation or progress callback propagate to the caller.
 */
export function entryInstances<
  Item extends EntryItem,
  Part,
  Object extends EntryObject<Part>,
  Mesh,
>(args: {
  readonly items: readonly Item[]
  readonly objects: ReadonlyMap<string, Object>
  readonly plate: number
  readonly plateMesh: (item: Item, part: Part) => Mesh
  readonly progress?: (completed: number, total: number) => void
}): readonly Entry<Item, Object, Mesh>[] {
  const entries: Entry<Item, Object, Mesh>[] = []
  const seen = new Map<string, number>()
  const items = args.items.filter((item) => item.plate === args.plate)
  for (const [index, item] of items.entries()) {
    const obj = args.objects.get(item.objectId)
    if (!obj) throw new Error(`Unknown object: ${item.objectId}`)
    const meshes = obj.parts.map((part) => args.plateMesh(item, part))
    const instance = seen.get(obj.id) ?? 0
    entries.push({ item, obj, instance, meshes })
    seen.set(obj.id, instance + 1)
    args.progress?.(index + 1, items.length)
  }
  return entries
}
