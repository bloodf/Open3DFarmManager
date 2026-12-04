// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import type { DiscoveryResult } from '../../../../../packages/farm-protocol/src/configuration-discovery.ts'
import { discoveryLabel, discoveryPrefill } from '../printer-discovery-view.ts'

type Printer = Extract<DiscoveryResult, { ok: true }>['printers'][number]

export function discoveryIdentity(printer: Printer) {
  const name = discoveryLabel(printer)
  const address = `${printer.host}${printer.port ? `:${printer.port}` : ''}`
  return {
    name,
    address,
    action: `Selecionar ${name} (${address})`,
    unavailable: discoveryPrefill(printer) === null,
  }
}
