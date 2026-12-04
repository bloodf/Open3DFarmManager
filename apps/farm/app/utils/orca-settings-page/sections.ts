// SPDX-License-Identifier: AGPL-3.0-or-later AND MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

/** Keep only named, addressable sections, with one link per target. */
export function sectionLinks(headings: { id: string; label: string }[]) {
  const seen = new Set<string>()
  return headings.flatMap(({ id, label }) => {
    const name = label.trim()
    if (!id || !name || seen.has(id)) return []
    seen.add(id)
    return [{ id, label: name }]
  })
}
