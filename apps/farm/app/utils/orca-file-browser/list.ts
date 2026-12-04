// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
// Copyright (c) 2026 bloodf

export function visibleEntries<T extends { name: string }>(
  entries: T[],
  query: string,
): T[] {
  const needle = query.trim().toLocaleLowerCase()
  return [...entries]
    .filter((entry) =>
      entry.name.split('/').at(-1)?.toLocaleLowerCase().includes(needle),
    )
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}
