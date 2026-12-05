// SPDX-License-Identifier: AGPL-3.0-or-later
import { EXPANDED_INVENTORY_PURPOSE } from '../../../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  encodeExpandedInventoryKeyMetadata,
  importExpandedInventoryKeyMetadata,
  isExpandedInventoryKeyMetadataCurrent,
} from '../../../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'
import { loadSpoolReadPurposeKey } from './spool-read-purpose-key-loader.ts'

type Config =
  | Readonly<{ enabled: false }>
  | Readonly<{ enabled: true; keyConfig: unknown; metadata: unknown }>
type Result =
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ status: 'available'; wire: string }>
const unavailable: Result = Object.freeze({ status: 'unavailable' })

/** Inactive utility: no route, global configuration or provisioning calls it. */
export async function createSpoolReadKeyMetadata(
  config: Config,
  options: Readonly<{
    loadKey?: typeof loadSpoolReadPurposeKey
    now?: () => number
  }> = {},
): Promise<Readonly<{ read: () => Promise<Result> }>> {
  const closed = Object.freeze({ read: async () => unavailable })
  if (!config.enabled) return closed
  try {
    const keyConfig: unknown = structuredClone(config.keyConfig)
    const wire = encodeExpandedInventoryKeyMetadata(config.metadata)
    const { metadata, publicKey } =
      await importExpandedInventoryKeyMetadata(wire)
    const loadKey = options.loadKey ?? loadSpoolReadPurposeKey
    const now = options.now ?? Date.now
    let previous = -1
    let failed = false
    const challenge = new TextEncoder().encode(
      'Open3DFarmManager/expanded-inventory-public-metadata-check/v1\0',
    )
    const read = async (): Promise<Result> => {
      if (failed) return unavailable
      try {
        const started = now()
        if (
          started < previous ||
          !isExpandedInventoryKeyMetadataCurrent(metadata, started)
        )
          throw Error()
        previous = started
        const key = await loadKey(keyConfig)
        if (
          key.status !== 'loaded' ||
          key.pin.purpose !== EXPANDED_INVENTORY_PURPOSE ||
          key.pin.issuer !== metadata.issuer ||
          key.pin.key_id !== metadata.key_id
        )
          throw Error()
        const signature = await crypto.subtle.sign(
          'Ed25519',
          key.signingKey,
          challenge,
        )
        if (
          !(await crypto.subtle.verify(
            'Ed25519',
            publicKey,
            signature,
            challenge,
          )) ||
          !(await crypto.subtle.verify(
            'Ed25519',
            key.pin.publicKey,
            signature,
            challenge,
          ))
        )
          throw Error()
        const finished = now()
        if (
          failed ||
          finished < previous ||
          !isExpandedInventoryKeyMetadataCurrent(metadata, finished)
        )
          throw Error()
        previous = finished
        return Object.freeze({ status: 'available', wire })
      } catch {
        failed = true
        return unavailable
      }
    }
    if ((await read()).status !== 'available') return closed
    return Object.freeze({ read })
  } catch {
    return closed
  }
}
