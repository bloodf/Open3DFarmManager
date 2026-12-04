// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/session.py.
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/session.py

const CHUNK_BYTES = 256 * 1024
const PART_NAME = /^Embedder (.+) \((embedded|open)\)$/

export interface DescriptionPartSnapshot {
  readonly id: string
  readonly name: string
  readonly subtype: string
  /** Number of scalar float32 positions and uint32 indices in the parsed mesh. */
  readonly positionCount: number
  readonly indexCount: number
}

export interface DescriptionEntrySnapshot {
  readonly id: string
  readonly name: string
  readonly item: number
  readonly instance: number
  readonly cut: boolean
  /** Refusal derived by the caller, including global block precedence. */
  readonly embeddedBlock: string | null
  readonly parts: readonly DescriptionPartSnapshot[]
}

export interface DescriptionSnapshot {
  readonly job: string
  readonly name: string
  readonly plate: number
  readonly plates: number
  readonly configSource: string
  readonly settings: {
    readonly layer_height: number | null
    readonly first_layer_height: number | null
    readonly pause_gcode: boolean
    readonly print_sequence: string
    readonly raft_layers: number
  }
  readonly blocks: readonly string[]
  /** Entries are the parsed build instances on the selected plate. */
  readonly entries: readonly DescriptionEntrySnapshot[]
  readonly existing: readonly {
    readonly id: string
    readonly object_id: string
    readonly name: string
    readonly label: string
    readonly mode: string
  }[]
  readonly pauses: readonly {
    readonly plate: number
    readonly top_z: number
    readonly type: string
    readonly extra: string
    readonly embedder: boolean
  }[]
}

function meshSizes(count: number) {
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > Math.floor(Number.MAX_SAFE_INTEGER / 4)
  ) {
    throw new RangeError(
      'mesh scalar count must be a non-negative safe integer with a safe byte size',
    )
  }
  const bytes = count * 4
  return {
    count: Math.floor(count / 3),
    bytes,
    chunks: Math.max(1, Math.ceil(bytes / CHUNK_BYTES)),
  }
}

export function describeProject(snapshot: DescriptionSnapshot) {
  const objects = snapshot.entries.map((entry, object) => ({
    object,
    id: entry.id,
    name: entry.name,
    item: entry.item,
    instance: entry.instance,
    cut: entry.cut,
    embedded_block: entry.embeddedBlock,
    parts: entry.parts.map((part, index) => {
      const pos = meshSizes(part.positionCount)
      const idx = meshSizes(part.indexCount)
      return {
        part: index,
        id: part.id,
        name: part.name,
        subtype: part.subtype,
        embedder: PART_NAME.test(part.name) && part.subtype === 'negative_part',
        vertices: pos.count,
        triangles: idx.count,
        pos_bytes: pos.bytes,
        idx_bytes: idx.bytes,
        pos_chunks: pos.chunks,
        idx_chunks: idx.chunks,
      }
    }),
  }))
  const onPlate = new Set(snapshot.entries.map((entry) => entry.id))
  return {
    job: snapshot.job,
    name: snapshot.name,
    plate: snapshot.plate,
    plates: snapshot.plates,
    config_source: snapshot.configSource,
    settings: { ...snapshot.settings },
    blocks: [...snapshot.blocks],
    objects,
    chunk_bytes: CHUNK_BYTES,
    existing: snapshot.existing
      .filter((part) => onPlate.has(part.object_id))
      .map((part) => ({ ...part })),
    pauses: snapshot.pauses
      .filter((pause) => pause.plate === snapshot.plate)
      .map(({ top_z, type, extra, embedder }) => ({
        top_z,
        type,
        extra,
        embedder,
      })),
  }
}
