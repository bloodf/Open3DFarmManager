import { describe, expect, it } from 'vitest'
import { readMoonrakerFirmware } from '../../packages/connector/src/moonraker/firmware.ts'
import { isWellFormedJsonString } from '../../packages/farm-protocol/src/string-bounds.ts'

/**
 * In-process fake transport. It records every RPC the reader attempts so the
 * tests can prove the observation stays read-only.
 */
function fakeClient(result: unknown) {
  const calls: { method: string; params: unknown }[] = []
  return {
    calls,
    async request(method: string, params: object): Promise<unknown> {
      calls.push({ method, params })
      return result
    },
  }
}

/** Reads a `machine.update.status` result that carries the given version info. */
function read(versionInfo: unknown) {
  return readMoonrakerFirmware(fakeClient({ version_info: versionInfo }))
}

describe('moonraker firmware observation boundaries', () => {
  describe('unknown and malformed version metadata', () => {
    it('observes nothing when the status result carries no version info object', async () => {
      for (const result of [
        undefined,
        null,
        'version_info',
        42,
        [],
        { version_info: null },
        { version_info: 'v1' },
        { version_info: [] },
        {},
      ]) {
        const client = fakeClient(result)
        expect(await readMoonrakerFirmware(client)).toBeUndefined()
        expect(client.calls).toEqual([
          { method: 'machine.update.status', params: {} },
        ])
      }
    })

    it('ignores components whose payload is not an object', async () => {
      expect(
        await read({ klipper: 'v1', moonraker: null, system: [] }),
      ).toBeUndefined()
      expect(
        await read({ klipper: 'v1', moonraker: { version: 'm1' } }),
      ).toStrictEqual({
        components: [{ name: 'moonraker', current: 'm1' }],
      })
    })

    it('drops a component whose version is not a non-empty string', async () => {
      for (const version of [12, 0, true, false, null, {}, [], '']) {
        expect(await read({ klipper: { version } })).toBeUndefined()
      }
      expect(
        await read({
          klipper: { version: 12, remote_version: 'v2' },
          moonraker: { version: 'm1' },
        }),
      ).toStrictEqual({
        components: [{ name: 'moonraker', current: 'm1' }],
      })
    })

    it('keeps the current version but no update status when the remote version is malformed', async () => {
      for (const remote of [42, '', null, {}, []]) {
        expect(
          await read({ klipper: { version: 'v1', remote_version: remote } }),
        ).toStrictEqual({
          current: 'v1',
          components: [{ name: 'klipper', current: 'v1' }],
        })
      }
    })
  })

  describe('validity metadata', () => {
    it('does not derive an update status from a component the source marks invalid', async () => {
      const result = await read({
        klipper: {
          version: 'v1',
          remote_version: 'v2',
          is_valid: false,
          update_available: true,
        },
      })
      expect(result && 'updateAvailable' in result).toBe(false)
    })

    it('keeps the update status unknown when only invalid components carry versions', async () => {
      const result = await read({
        klipper: { version: 'v1', remote_version: 'v2', is_valid: false },
        moonraker: { version: 'm1', remote_version: 'm2', is_valid: false },
        system: { version: 's1', is_valid: false },
      })
      expect(result && 'updateAvailable' in result).toBe(false)
    })

    it('treats a non-boolean validity flag as absent rather than as a rejection', async () => {
      const result = await read({
        klipper: { version: 'v1', remote_version: 'v2', is_valid: 'false' },
      })
      expect(result?.updateAvailable).toBe(true)
    })

    it('reads a valid component next to an invalid one', async () => {
      const result = await read({
        klipper: { version: 'v1', remote_version: 'v2', is_valid: false },
        moonraker: {
          version: 'v0.9.3',
          remote_version: 'v0.9.4',
          is_valid: true,
        },
      })
      expect(result?.updateAvailable).toBe(true)
    })
  })

  describe('sanitized strings', () => {
    it('bounds over-long versions to the wire limit', async () => {
      const result = await read({
        klipper: { version: 'v'.repeat(80), remote_version: 'r'.repeat(100) },
      })
      expect(result?.components).toStrictEqual([
        { name: 'klipper', current: 'v'.repeat(64), latest: 'r'.repeat(64) },
      ])
      expect(result && 'updateAvailable' in result).toBe(false)
    })

    it('keeps a version well-formed when it carries a lone surrogate', async () => {
      const result = await read({ klipper: { version: '\uD800abc' } })
      expect(result?.current).toBe('\uFFFDabc')
      expect(isWellFormedJsonString(result?.current ?? '')).toBe(true)
    })

    it('replaces a lone surrogate that stands alone as the whole version', async () => {
      const result = await read({ klipper: { version: '\uD800' } })
      expect(result?.current).toBe('\uFFFD')
      expect(isWellFormedJsonString(result?.current ?? '')).toBe(true)
    })

    it('never splits a surrogate pair at the wire limit', async () => {
      const result = await read({
        klipper: { version: `${'a'.repeat(63)}\u{1F600}` },
      })
      expect(result?.current).toBe('a'.repeat(63))
      expect(isWellFormedJsonString(result?.current ?? '')).toBe(true)
    })
  })

  describe('absent update evidence', () => {
    it('omits the update status when no component carries update evidence', async () => {
      const result = await read({ klipper: { version: 'v1' } })
      expect(result && 'updateAvailable' in result).toBe(false)
    })

    it('keeps an explicit update verdict', async () => {
      expect(
        (await read({ klipper: { version: 'v1', update_available: false } }))
          ?.updateAvailable,
      ).toBe(false)
      expect(
        (await read({ klipper: { version: 'v1', update_available: true } }))
          ?.updateAvailable,
      ).toBe(true)
    })

    it('prefers an explicit update verdict over an inferred comparison', async () => {
      const result = await read({
        klipper: {
          version: 'v1',
          remote_version: 'v2',
          update_available: false,
        },
      })
      expect(result?.updateAvailable).toBe(false)
    })
  })

  describe('update status policy', () => {
    it('reports an update when the remote version is newer', async () => {
      const result = await read({
        klipper: { version: 'v0.12.0', remote_version: 'v0.12.1' },
      })
      expect(result?.updateAvailable).toBe(true)
    })

    it('reports no update when the remote version is not newer', async () => {
      const result = await read({
        klipper: { version: 'v2.0', remote_version: 'v1.9' },
      })
      expect(result?.updateAvailable).toBe(false)
    })

    it('treats equal versions as no update', async () => {
      const result = await read({
        klipper: { version: 'm1', remote_version: 'm1' },
      })
      expect(result?.updateAvailable).toBe(false)
    })

    it('preserves the unknown status for versions that cannot be ordered', async () => {
      for (const [current, latest] of [
        ['vendor-a', 'vendor-b'],
        ['m1', 'm2'],
        ['v0.12.0-rc1', 'v0.12.0'],
      ]) {
        const result = await read({
          klipper: { version: current, remote_version: latest },
        })
        expect(result && 'updateAvailable' in result).toBe(false)
      }
    })

    it('aggregates an update claim from any component', async () => {
      const result = await read({
        klipper: { version: 'v0.12.0', remote_version: 'v0.12.0' },
        moonraker: { version: 'v0.9.3', remote_version: 'v0.9.4' },
      })
      expect(result?.updateAvailable).toBe(true)
    })
  })

  describe('read-only observation', () => {
    it('never issues an update or write request', async () => {
      const client = fakeClient({
        version_info: { klipper: { version: 'v1', remote_version: 'v2' } },
      })
      await readMoonrakerFirmware(client)
      expect(client.calls.map((call) => call.method)).toEqual([
        'machine.update.status',
      ])
    })

    it('never issues an update or write request for a malformed payload', async () => {
      const client = fakeClient({ version_info: { klipper: { version: 12 } } })
      await readMoonrakerFirmware(client)
      expect(client.calls.map((call) => call.method)).toEqual([
        'machine.update.status',
      ])
    })
  })
})
