// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723

/** Toggle the selected recording without performing a media action. */
export function toggleRecordingSelection(
  selected: string | null,
  file: string,
): string | null {
  return selected === file ? null : file
}
