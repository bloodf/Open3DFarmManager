// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
// trays.py. The caller supplies documents; printer data never becomes a filesystem path.
import { record } from './toolheads.ts'

type Preset = Readonly<{ file?: string; inherits?: string; user?: boolean }>
const first = (value: unknown): string => {
  const item: unknown = Array.isArray(value) ? value[0] : value
  return typeof item === 'string' ? item.trim() : ''
}
/** Parent documents are resolved by preset name within the caller's trusted index. */
export function snapmakerU1PresetFilament(
  name: string,
  index: Readonly<Record<string, Preset>>,
  read: (file: string) => unknown,
) {
  let entry = Object.hasOwn(index, name) ? index[name] : undefined
  if (entry?.user && entry.inherits)
    entry = Object.hasOwn(index, entry.inherits)
      ? index[entry.inherits]
      : undefined
  let id = '',
    type = ''
  for (let depth = 0; depth < 6 && entry?.file; depth++) {
    let document: unknown
    try {
      document = read(entry.file)
    } catch {
      break
    }
    const doc = record(document)
    id ||= first(doc.filament_id)
    type ||= first(doc.filament_type)
    const parent = first(doc.inherits)
    if ((id && type) || !parent) break
    entry = Object.hasOwn(index, parent) ? index[parent] : undefined
  }
  return { id, type }
}
