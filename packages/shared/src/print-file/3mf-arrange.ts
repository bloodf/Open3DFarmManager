// SPDX-License-Identifier: AGPL-3.0-or-later
// Domain types for the plate organizer facade described in
// docs/roadmap/organizer-application-design.md. Types only: no reader, writer,
// source registry or hashing lives here, and nothing is re-exported from the
// package root. Proposals carry domain summaries only; transform text, XML
// spans, raw bytes, edit lists and source handles stay server-private.

/** Choices a caller may make for one plate; everything else is recomputed. */
export interface ArrangeChoices {
  /** 1-based plate number. */
  readonly plate: number
  /** Requested gap in millimetres, finite, in [0, 20]. */
  readonly spacingMm: number
  readonly quarterTurns: boolean
}

/** Stable identity of one build item. */
export interface ItemKey {
  /** 0-based position of the item in <build>. */
  readonly buildIndex: number
  readonly objectId: string
  /** 0-based occurrence of objectId among build items, in build order. */
  readonly occurrence: number
  readonly name: string
}

export interface RectMm {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

export interface ArrangementProposalItem {
  readonly key: ItemKey
  /** Counter-clockwise quarter turns viewed from +Z. */
  readonly quarterTurns: 0 | 1 | 2 | 3
  /** Current XY bounds in the plate frame (same frame as bedMm). */
  readonly beforeMm: RectMm
  /** Proposed XY bounds in the plate frame (same frame as bedMm). */
  readonly afterMm: RectMm
}

/**
 * Reviewable summary of one recomputable plan. The digest is opaque: its
 * inputs are private and a matching digest never grants save or print
 * authority on its own.
 */
export interface ArrangementProposal {
  /** Lowercase hex SHA-256 of the private canonical plan. */
  readonly planDigest: string
  readonly plate: number
  readonly plateCount: number
  /** Plate-frame printable rectangle. */
  readonly bedMm: RectMm
  /** Requested spacing raised to the by-object clearance when larger. */
  readonly effectiveSpacingMm: number
  /** Every item of the plate, in build order. */
  readonly items: readonly ArrangementProposalItem[]
}

/** Stable domain refusal codes; ZIP internals collapse into unreadable-archive. */
export type ArrangeRefusalCode =
  // reader profile plate-model-v1
  | 'invalid-request'
  | 'unreadable-archive'
  | 'unsupported-relationship'
  | 'missing-model'
  | 'malformed-xml'
  | 'unsupported-xml'
  | 'unsupported-unit'
  | 'unsupported-extension'
  | 'unsupported-attribute'
  | 'unsupported-object'
  | 'unsupported-component'
  | 'unsupported-part-subtype'
  | 'duplicate-identity'
  | 'missing-reference'
  | 'non-finite-number'
  | 'invalid-config'
  | 'missing-bed'
  | 'unsupported-bed'
  | 'invalid-plates'
  | 'plate-not-found'
  | 'unknown-clearance'
  | 'item-crosses-plate'
  | 'empty-plate'
  | 'limit-exceeded'
  // placement bbox-quarter-v1
  | 'invalid-model'
  | 'invalid-choices'
  | 'invalid-options'
  | 'unsupported-item'
  | 'spacing-too-large'
  | 'does-not-fit'
  | 'no-change'
  | 'search-exhausted'
  // verified source and apply
  | 'source-changed'
  | 'unsupported-for-apply'
  | 'storage-unavailable'
  | 'plan-changed'
  | 'write-verification-failed'
  | 'cancelled'

export interface ArrangeRefusal {
  readonly ok: false
  readonly code: ArrangeRefusalCode
  /** Accessible pt-BR reason. */
  readonly reason: string
}

export type ArrangePlanResult =
  { readonly ok: true; readonly proposal: ArrangementProposal } | ArrangeRefusal
