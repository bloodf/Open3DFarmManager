// SPDX-License-Identifier: MIT
// Copyright (c) 2026 bloodf
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

export const MAX_EXTRUDE_MM = 100
export const MAX_RETRACT_MM = 50
export const MAX_FEED = 6000

/** The setpoint's validate path refuses a value without clamping it. */
export function extrusionValues(
  length: string,
  feed: string,
  direction: 1 | -1,
) {
  const max = direction === 1 ? MAX_EXTRUDE_MM : MAX_RETRACT_MM
  const mm = Number(length)
  const rate = Number(feed)
  if (!length.trim() || !Number.isFinite(mm) || mm < 0.1 || mm > max) {
    return { error: `Informe um comprimento entre 0,1 e ${max} mm.` } as const
  }
  if (!feed.trim() || !Number.isFinite(rate) || rate < 1 || rate > MAX_FEED) {
    return {
      error: `Informe uma velocidade entre 1 e ${MAX_FEED} mm/min.`,
    } as const
  }
  return { lengthMm: direction * mm, feed: rate } as const
}
