// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export const CALCULATOR_SETTINGS_SAVE_CAP = 16 * 1024 * 1024

export class CalculatorSettingsWriteError extends Error {
  readonly code: 'bad_json' | 'too_large'

  constructor(code: 'bad_json' | 'too_large', message: string) {
    super(message)
    this.name = 'CalculatorSettingsWriteError'
    this.code = code
  }
}

/** Replaces a trusted internal settings path; this is not an export publisher. */
export async function saveCalculatorSettingsJson(
  path: string,
  value: unknown,
  options: {
    maxBytes?: number
    /** Test seam for a failure after writing, before synchronization and replacement. */
    afterWrite?: () => void | Promise<void>
  } = {},
): Promise<void> {
  let json: string
  try {
    json = JSON.stringify(
      value,
      (_key, item: unknown) => {
        if (
          item === undefined ||
          typeof item === 'function' ||
          typeof item === 'symbol' ||
          typeof item === 'bigint' ||
          (typeof item === 'number' && !Number.isFinite(item)) ||
          (typeof item === 'object' &&
            item !== null &&
            Object.getOwnPropertySymbols(item).some((symbol) =>
              Object.prototype.propertyIsEnumerable.call(item, symbol),
            ))
        )
          throw new TypeError('Value is not JSON serializable')
        return item
      },
      2,
    )
  } catch (cause) {
    throw new CalculatorSettingsWriteError('bad_json', String(cause))
  }
  const data = Buffer.from(json, 'utf8')
  const maxBytes = options.maxBytes ?? CALCULATOR_SETTINGS_SAVE_CAP
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0 ||
    maxBytes > CALCULATOR_SETTINGS_SAVE_CAP
  )
    throw new RangeError('Invalid settings size limit')
  if (data.length > maxBytes)
    throw new CalculatorSettingsWriteError('too_large', `${data.length} bytes`)

  const directory = dirname(path)
  await mkdir(directory, { recursive: true })
  const temp = join(directory, `${basename(path)}.${randomUUID()}.tmp`)
  // Only unlink a file we successfully created; a collision belongs to someone else.
  const handle = await open(temp, 'wx', 0o600)
  try {
    try {
      let offset = 0
      while (offset < data.length) {
        const { bytesWritten } = await handle.write(
          data,
          offset,
          data.length - offset,
        )
        if (bytesWritten === 0)
          throw new Error('Unable to complete settings write')
        offset += bytesWritten
      }
      await options.afterWrite?.()
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temp, path)
  } catch (cause) {
    await unlink(temp).catch(() => {})
    throw cause
  }
}
