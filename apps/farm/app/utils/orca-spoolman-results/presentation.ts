// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import {
  describeSpoolmanStatus,
  type SpoolmanConnectorResult,
} from '../spoolman-onboarding.ts'

// An uncertain outcome must never be presented as a successful state.
export function spoolmanResultStatus(result: SpoolmanConnectorResult) {
  if (result.outcome === 'unknown')
    return { state: 'unknown', label: 'Resultado desconhecido' } as const
  return { state: result.status, label: describeSpoolmanStatus(result.status) }
}

// Like OuiKeyValue, retain zero and replace missing or empty values with a dash.
export function spoolmanFactValue(value: string | number | null | undefined) {
  return value == null || value === '' ? '—' : value
}
