import {
  matchCompatibility,
  type ObservedPrinterIdentity,
} from './compatibility/match.ts'
import { capabilityLabels } from './compatibility/index.ts'

export function printerIdentityView(
  identity: ObservedPrinterIdentity | null | undefined,
) {
  const model = identity?.model?.trim()
  // A vendor alone must not borrow a catalog entry's qualification.
  const match = matchCompatibility(model ? identity : null)
  return {
    model: model || 'não identificado',
    firmware: identity?.firmware?.trim() || 'não identificado',
    compatibility: match.identified
      ? {
          href: `/compatibilidade#${match.product.id}`,
          label: match.label,
          statuses: Object.entries(match.statusLabels).map(([key, value]) => ({
            label: capabilityLabels[key as keyof typeof capabilityLabels],
            value,
          })),
        }
      : null,
  }
}
