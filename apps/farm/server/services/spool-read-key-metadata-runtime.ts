// SPDX-License-Identifier: AGPL-3.0-or-later
import { isDeepStrictEqual } from 'node:util'
import { createSpoolReadKeyMetadata } from '../utils/spool-read-key-metadata.ts'
import { loadSpoolReadPurposeKey } from '../utils/spool-read-purpose-key-loader.ts'

type Options = Parameters<typeof createSpoolReadKeyMetadata>[1]
type Factory = Awaited<ReturnType<typeof createSpoolReadKeyMetadata>>

/** One current generation, owned by the application handler, never by a request. */
export function createSpoolReadKeyMetadataReader() {
  let current:
    | {
        config: unknown
        loadKey: NonNullable<Options>['loadKey']
        now: NonNullable<Options>['now']
        factory: Promise<Factory>
      }
    | undefined
  return async (raw: unknown, options: Options = {}) => {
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
    ) {
      current = undefined
      return { status: 'unavailable' } as const
    }
    try {
      if (
        !current ||
        !isDeepStrictEqual(current.config, raw) ||
        current.loadKey !== options.loadKey ||
        current.now !== options.now
      ) {
        current = undefined
        const config = structuredClone(raw)
        let key: ReturnType<typeof loadSpoolReadPurposeKey> | undefined
        const loadKey = options.loadKey ?? loadSpoolReadPurposeKey
        current = {
          config,
          loadKey: options.loadKey,
          now: options.now,
          factory: createSpoolReadKeyMetadata(
            { enabled: true, keyConfig: raw.keyConfig, metadata: raw.metadata },
            { ...options, loadKey: (config) => (key ??= loadKey(config)) },
          ),
        }
      }
      const generation = current
      const factory = await generation.factory
      if (current !== generation) return { status: 'unavailable' } as const
      const result = await factory.read()
      return current === generation
        ? result
        : ({ status: 'unavailable' } as const)
    } catch {
      return { status: 'unavailable' } as const
    }
  }
}

export const readSpoolReadKeyMetadata = createSpoolReadKeyMetadataReader()
