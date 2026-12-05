import type { z } from 'zod'
import type { PrinterDetailStreamUpdate } from '../../../../packages/farm-protocol/src/printer-detail-stream.ts'

type DetailFrame = Pick<
  z.infer<typeof PrinterDetailStreamUpdate>,
  'printerKey' | 'vendor' | 'capabilities'
>

/** Backend whose existing read-only file listing the printer page may offer. */
export type FilePickerBinding = 'kobra-x' | 'moonraker'

/**
 * Picks the file listing the detail feed itself advertises for this page.
 * Kobra X keeps its previous rule unchanged. Klipper/Moonraker qualifies only
 * through a current, live frame of this exact printer that carries no vendor
 * and explicitly lists `files`; nothing is inferred from names or hosts.
 */
export function filePickerBinding(input: {
  frame: DetailFrame | undefined
  printerKey: string
  live: boolean
}): FilePickerBinding | undefined {
  const { frame } = input
  if (frame?.vendor === 'kobra-x') return 'kobra-x'
  if (
    !frame ||
    !input.live ||
    frame.vendor !== undefined ||
    frame.printerKey !== input.printerKey ||
    !frame.capabilities.includes('files')
  )
    return undefined
  return 'moonraker'
}
