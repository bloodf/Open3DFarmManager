// SPDX-License-Identifier: MIT
// Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
import assert from 'node:assert/strict'
import {
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  CalculatorSettingsWriteError,
  saveCalculatorSettingsJson,
} from '../../apps/farm/server/utils/library/calculator-atomic-settings-write.ts'

async function withDirectory(run: (directory: string) => Promise<void>) {
  const root = process.env.ORQ_TMP
  if (!root) throw new Error('ORQ_TMP is required')
  const directory = await mkdtemp(join(root, 'calculator-settings-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('replaces settings with formatted UTF-8 JSON', async () => {
  await withDirectory(async (directory) => {
    const target = join(directory, 'nested', 'settings.json')
    await saveCalculatorSettingsJson(target, { name: 'antigo' })
    await saveCalculatorSettingsJson(target, { name: 'ação', count: 2 })
    assert.equal(
      await readFile(target, 'utf8'),
      '{\n  "name": "ação",\n  "count": 2\n}',
    )
    assert.deepEqual(await readdir(join(directory, 'nested')), [
      'settings.json',
    ])
  })
})

test('rejects invalid data and UTF-8 byte limit before replacing the original', async () => {
  await withDirectory(async (directory) => {
    const target = join(directory, 'settings.json')
    await writeFile(target, 'original')
    const circular: { self?: unknown } = {}
    circular.self = circular
    for (const value of [
      NaN,
      Infinity,
      { value: undefined },
      [Symbol('x')],
      1n,
      circular,
    ]) {
      await assert.rejects(
        saveCalculatorSettingsJson(target, value),
        (error: unknown) =>
          error instanceof CalculatorSettingsWriteError &&
          error.code === 'bad_json',
      )
      assert.equal(await readFile(target, 'utf8'), 'original')
    }
    await assert.rejects(
      saveCalculatorSettingsJson(target, 'é', { maxBytes: 3 }),
      (error: unknown) =>
        error instanceof CalculatorSettingsWriteError &&
        error.code === 'too_large',
    )
    assert.equal(await readFile(target, 'utf8'), 'original')
    assert.deepEqual(await readdir(directory), ['settings.json'])
    await saveCalculatorSettingsJson(target, 'é', { maxBytes: 4 })
    assert.equal(await readFile(target, 'utf8'), '"é"')
  })
})

test('write failure closes its descriptor and removes only its temporary file', async () => {
  await withDirectory(async (directory) => {
    const target = join(directory, 'settings.json')
    await writeFile(target, 'original')
    await writeFile(join(directory, 'other.tmp'), 'other')
    await assert.rejects(
      saveCalculatorSettingsJson(
        target,
        { changed: true },
        {
          afterWrite: () => {
            throw new Error('injected failure')
          },
        },
      ),
      /injected failure/,
    )
    assert.equal(await readFile(target, 'utf8'), 'original')
    assert.equal(await readFile(join(directory, 'other.tmp'), 'utf8'), 'other')
    assert.deepEqual((await readdir(directory)).sort(), [
      'other.tmp',
      'settings.json',
    ])
    if (process.platform === 'linux') {
      const descriptors = await readdir('/proc/self/fd')
      const paths = await Promise.all(
        descriptors.map((fd) =>
          readlink(`/proc/self/fd/${fd}`).catch(() => ''),
        ),
      )
      assert.equal(
        paths.some((path) => path.startsWith(directory + '/')),
        false,
      )
    }
  })
})
