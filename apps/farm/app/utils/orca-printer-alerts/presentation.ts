// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import type { FarmAlert } from '../farm-alerts.ts'

/** The source banner announces errors assertively and other states politely. */
export function alertAnnouncementRole(
  alerts: readonly FarmAlert[],
): 'alert' | 'status' {
  return alerts.some((alert) => alert.tone === 'error') ? 'alert' : 'status'
}
