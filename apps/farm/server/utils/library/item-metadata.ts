import type { Sql } from 'postgres'
import { z } from 'zod'
import type { LibraryItem } from './store.ts'

/**
 * Mutable library item metadata (title, tags, notes) shared by the session
 * library routes and the integration API. Callers authorize first and pass an
 * open transaction; nothing here authenticates, reads file bytes, touches
 * versions or contacts a Connector.
 */

/** Fields a metadata change may set, in receipt order. */
export const ITEM_METADATA_FIELDS = ['title', 'tags', 'notes'] as const
export type ItemMetadataField = (typeof ITEM_METADATA_FIELDS)[number]

export const MAX_ITEM_TITLE_LENGTH = 200
export const MAX_ITEM_TAGS = 32
/** Longest accepted tag, and the same bound for a suggestion prefix. */
export const MAX_TAG_LENGTH = 64
export const MAX_ITEM_NOTES_LENGTH = 2000

/**
 * Notes keep line breaks, tabs and other text as sent; only NUL (U+0000) is
 * refused because storage and exports cannot carry it.
 */
export function hasNotesNul(notes: string): boolean {
  return notes.includes('\u0000')
}
/** Bounded JSON limits of a metadata request body. */
export const ITEM_METADATA_JSON_LIMITS = {
  maxBytes: 32768,
  maxValues: 40,
  maxDepth: 3,
  maxStringChars: 2000,
} as const

const control = /[\p{Cc}\p{Cs}]/u
/** A tag or a suggestion prefix: bounded length, no control or surrogate characters. */
export const validTag = (value: string) =>
  value.length <= MAX_TAG_LENGTH && !control.test(value)

/** Mutable item metadata, separate from immutable version snapshots. */
export interface LibraryItemMetadata extends LibraryItem {
  notes: string
  metadataRevision: number
}

/** A requested change. Absent fields are kept. */
export interface ItemMetadataPatch {
  expectedMetadataRevision: number
  title?: string
  tags?: string[]
  notes?: string
}

/** A validated change: trimmed title, trimmed unique tags, at least one field. */
export interface NormalizedItemMetadataPatch {
  expectedMetadataRevision: number
  fields: readonly [ItemMetadataField, ...ItemMetadataField[]]
  title?: string
  tags?: string[]
  notes?: string
}

/** Request body schema. Trims and de-duplicates tags; needs at least one field. */
export const itemMetadataPatchSchema = z
  .strictObject({
    expectedMetadataRevision: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER),
    title: z
      .string()
      .trim()
      .min(1)
      .max(MAX_ITEM_TITLE_LENGTH)
      .refine((value) => !control.test(value))
      .optional(),
    tags: z
      .array(z.string().trim())
      .transform((tags) => [...new Set(tags.filter(Boolean))])
      .refine(
        (tags) =>
          tags.length <= MAX_ITEM_TAGS &&
          tags.every(
            (tag) => tag.length <= MAX_TAG_LENGTH && !control.test(tag),
          ),
      )
      .optional(),
    notes: z
      .string()
      .max(MAX_ITEM_NOTES_LENGTH)
      .refine((value) => !hasNotesNul(value))
      .optional(),
  })
  .refine(
    (body) =>
      body.title !== undefined ||
      body.tags !== undefined ||
      body.notes !== undefined,
  )

/** Validates and normalizes a change, or null when it is not acceptable. */
export function normalizeItemMetadataPatch(
  patch: ItemMetadataPatch,
): NormalizedItemMetadataPatch | null {
  const title = patch.title?.trim()
  const tags =
    patch.tags === undefined
      ? undefined
      : [...new Set(patch.tags.map((tag) => tag.trim()).filter(Boolean))]
  const [first, ...rest] = ITEM_METADATA_FIELDS.filter(
    (field) => patch[field] !== undefined,
  )
  if (
    first === undefined ||
    !Number.isSafeInteger(patch.expectedMetadataRevision) ||
    patch.expectedMetadataRevision < 0 ||
    (title !== undefined &&
      (!title ||
        title.length > MAX_ITEM_TITLE_LENGTH ||
        control.test(title))) ||
    (tags !== undefined &&
      (tags.length > MAX_ITEM_TAGS || tags.some((tag) => !validTag(tag)))) ||
    (patch.notes !== undefined &&
      (patch.notes.length > MAX_ITEM_NOTES_LENGTH || hasNotesNul(patch.notes)))
  )
    return null
  return {
    expectedMetadataRevision: patch.expectedMetadataRevision,
    fields: [first, ...rest],
    ...(title === undefined ? {} : { title }),
    ...(tags === undefined ? {} : { tags }),
    ...(patch.notes === undefined ? {} : { notes: patch.notes }),
  }
}

/**
 * Which items a caller may address. Session members see archived items; the
 * integration API conceals them as it does for its item read.
 */
export type ItemMetadataVisibility = 'all' | 'unarchived'

export interface ItemMetadataTarget {
  farmId: string
  itemId: string
  visibility: ItemMetadataVisibility
}

/** What one applied change records. Never carries field contents. */
export interface ItemMetadataReceipt {
  farmId: string
  itemId: string
  priorRevision: number
  newRevision: number
  fields: readonly ItemMetadataField[]
}

/**
 * Writes the caller's audit row inside the same transaction. A throw rejects
 * the transaction, so the change is never kept without its audit.
 */
export type ItemMetadataAudit = (
  tx: Sql,
  receipt: ItemMetadataReceipt,
) => Promise<void>

export type ItemMetadataUpdate =
  | { ok: true; item: LibraryItemMetadata }
  | {
      ok: false
      /** `revision-exhausted`: the revision cannot grow past the safe-integer limit. */
      reason: 'not-found' | 'stale-revision' | 'revision-exhausted'
    }

const COLUMNS = (tx: Sql) =>
  tx`id, title, tags, archived, created_at::float8 AS "createdAt", notes, metadata_revision::float8 AS "metadataRevision"`
const VISIBLE = (tx: Sql, visibility: ItemMetadataVisibility) =>
  visibility === 'unarchived' ? tx`AND archived = false` : tx``

/** The item's current metadata, or null when it is not in the farm. */
export async function readItemMetadata(
  tx: Sql,
  target: ItemMetadataTarget,
): Promise<LibraryItemMetadata | null> {
  const rows = await tx<LibraryItemMetadata[]>`SELECT ${COLUMNS(tx)}
          FROM farm.library_items WHERE farm_id=${target.farmId}::uuid AND id=${target.itemId}::uuid ${VISIBLE(tx, target.visibility)}`
  return rows[0] ?? null
}

/**
 * Compare-and-set update under the item's row lock, then the caller's audit in
 * the same transaction. Only title, tags, notes and the revision change.
 */
export async function updateItemMetadata(
  tx: Sql,
  input: {
    target: ItemMetadataTarget
    patch: NormalizedItemMetadataPatch
    audit: ItemMetadataAudit
  },
): Promise<ItemMetadataUpdate> {
  const { target, patch } = input
  const rows = await tx<LibraryItemMetadata[]>`SELECT ${COLUMNS(tx)}
          FROM farm.library_items WHERE farm_id=${target.farmId}::uuid AND id=${target.itemId}::uuid ${VISIBLE(tx, target.visibility)} FOR UPDATE`
  const current = rows[0]
  if (!current) return { ok: false, reason: 'not-found' }
  if (current.metadataRevision !== patch.expectedMetadataRevision)
    return { ok: false, reason: 'stale-revision' }
  if (
    !Number.isSafeInteger(current.metadataRevision) ||
    current.metadataRevision >= Number.MAX_SAFE_INTEGER
  )
    return { ok: false, reason: 'revision-exhausted' }
  const updated = await tx<LibraryItemMetadata[]>`UPDATE farm.library_items
          SET title=${patch.title ?? current.title}, tags=${patch.tags ?? current.tags}, notes=${patch.notes ?? current.notes}, metadata_revision=metadata_revision+1
          WHERE farm_id=${target.farmId}::uuid AND id=${target.itemId}::uuid AND metadata_revision=${patch.expectedMetadataRevision}
          RETURNING ${COLUMNS(tx)}`
  const item = updated[0]
  if (!item) return { ok: false, reason: 'stale-revision' }
  await input.audit(tx, {
    farmId: target.farmId,
    itemId: target.itemId,
    priorRevision: current.metadataRevision,
    newRevision: item.metadataRevision,
    fields: patch.fields,
  })
  return { ok: true, item }
}
