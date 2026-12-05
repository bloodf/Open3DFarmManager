// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineEventHandler, setHeader, setResponseStatus } from 'h3'
import { MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES } from '../../../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'
import {
  createSpoolReadKeyMetadataReader,
  readSpoolReadKeyMetadata,
} from '../services/spool-read-key-metadata-runtime.ts'

export function createSpoolReadKeyMetadataHandler(
  config: () => unknown,
  options: Parameters<typeof readSpoolReadKeyMetadata>[1] = {},
) {
  const readMetadata = createSpoolReadKeyMetadataReader()
  return defineEventHandler(async (event) => {
    setHeader(event, 'Cache-Control', 'no-store')
    setHeader(event, 'Content-Type', 'application/json')
    try {
      const result = await readMetadata(config(), options)
      if (
        result.status === 'available' &&
        new TextEncoder().encode(result.wire).byteLength <=
          MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES
      )
        return result.wire
    } catch {
      // The response must not expose configuration or loader errors.
    }
    setResponseStatus(event, 503)
    return '{"error":"unavailable"}'
  })
}
