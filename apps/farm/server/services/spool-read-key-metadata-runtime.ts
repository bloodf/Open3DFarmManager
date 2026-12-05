// SPDX-License-Identifier: AGPL-3.0-or-later
import { createSpoolReadKeyMetadata } from '../utils/spool-read-key-metadata.ts'

export async function readSpoolReadKeyMetadata(
  raw: unknown,
  options: Parameters<typeof createSpoolReadKeyMetadata>[1] = {},
) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('enabled' in raw) ||
    raw.enabled !== true ||
    !('keyConfig' in raw) ||
    !('metadata' in raw) ||
    Object.keys(raw).some(
      (key) => !['enabled', 'keyConfig', 'metadata'].includes(key),
    )
  )
    return { status: 'unavailable' } as const
  const factory = await createSpoolReadKeyMetadata(
    { enabled: true, keyConfig: raw.keyConfig, metadata: raw.metadata },
    options,
  )
  return factory.read()
}
