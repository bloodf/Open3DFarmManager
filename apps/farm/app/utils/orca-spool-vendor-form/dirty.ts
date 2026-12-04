/* SPDX-License-Identifier: MIT
 * Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
 */
import type { VendorFormState } from '../spool-library-format.ts'

export function vendorFormDirty(
  current: VendorFormState,
  initial: VendorFormState,
): boolean {
  return (
    current.name !== initial.name ||
    current.emptySpoolWeight !== initial.emptySpoolWeight ||
    current.externalId !== initial.externalId ||
    current.comment !== initial.comment
  )
}
