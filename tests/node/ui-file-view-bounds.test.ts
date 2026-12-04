// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_UPLOAD_BYTES,
  filesAvailability,
  printOutcomeText,
  printableEntry,
  printableFile,
  validateUpload,
} from '../../apps/farm/app/utils/files-view.ts'
import type {
  FarmKeyState,
  FarmRow,
} from '../../apps/farm/app/utils/farm-view.ts'

const extensionMessage = 'Selecione um arquivo .gcode ou .3mf.'
const sizeMessage = 'O arquivo deve ter entre 1 byte e 512 MiB.'
const nameMessage =
  'Nome inválido. Use letras sem acentos, números, espaços, ponto, hífen ou sublinhado, sem dois pontos consecutivos.'

// Runtime values that do not honour the declared types.
const upload = (name: unknown, size: unknown) =>
  validateUpload({ name, size } as { name: string; size: number })
const entry = (value: Record<string, unknown>) =>
  printableEntry(value as Parameters<typeof printableEntry>[0])

test('upload refuses names carrying separators, controls or lookalikes', () => {
  for (const name of [
    'pasta/peca.gcode',
    'pasta\\peca.gcode',
    '/peca.gcode',
    'C:\\peca.gcode',
    'pasta%2Fpeca.gcode',
    'pasta\u2215peca.gcode',
    'pasta\uff0fpeca.gcode',
    'peca\u0000.gcode',
    'peca\n.gcode',
    'peca\u007f.gcode',
    'peca\u0085.gcode',
    'peca\u202e.gcode',
    'peca\u200b.gcode',
    '.gcode',
    '..gcode',
  ])
    assert.equal(upload(name, 1), nameMessage, JSON.stringify(name))
})

test('upload requires the real extension at the very end of the name', () => {
  for (const name of [
    'peca.gcode ',
    'peca.gcode\n',
    'peca.gcode\u0000.exe',
    'peca.gcode.exe',
    'peca.gcode/',
    'peca.gco',
    'gcode',
    '',
  ])
    assert.equal(upload(name, 1), extensionMessage, JSON.stringify(name))
})

test('upload limits the name stem to the transfer protocol length', () => {
  assert.equal(upload(`${'a'.repeat(200)}.gcode`, 1), undefined)
  assert.equal(upload(`${'a'.repeat(201)}.gcode`, 1), nameMessage)
})

test('upload refuses missing or malformed metadata without throwing', () => {
  for (const size of [undefined, null, '1', -1, 1.5, Infinity, 2 ** 53])
    assert.equal(upload('peca.gcode', size), sizeMessage, String(size))
  for (const name of [undefined, null, 7, {}])
    assert.equal(upload(name, 1), extensionMessage, String(name))
  assert.equal(upload(['peca.gcode'], 1), nameMessage)
  assert.equal(upload('peca.gcode', MAX_UPLOAD_BYTES), undefined)
})

test('every accepted upload name is also a valid generic print target', () => {
  for (const name of [
    'peca.gcode',
    ' peca com espacos nas pontas .gcode',
    '.oculto.GCODE',
    `${'a'.repeat(200)}.3mf`,
  ]) {
    assert.equal(upload(name, 1), undefined, name)
    assert.equal(printableFile(name), true, name)
  }
})

test('print target refuses separators, traversal, controls and bad lengths', () => {
  for (const name of [
    '',
    '..',
    'pasta/peca.gcode',
    'pasta\\peca.gcode',
    '/peca.gcode',
    'peca.gcode/',
    'peca\n.gcode',
    'peca.gcode\r',
    'peca\u007f.gcode',
    `${'a'.repeat(250)}.gcode`,
  ]) {
    assert.equal(printableFile(name), false, JSON.stringify(name))
    assert.equal(printableFile(name, 'anycubic'), false, JSON.stringify(name))
  }
  assert.equal(printableFile(`${'a'.repeat(249)}.gcode`), true)
  for (const name of [undefined, null, 7, ['peca.gcode']])
    assert.equal(printableFile(name as unknown as string), false, String(name))
})

test('Anycubic vendor casing cannot bypass the stricter start rule', () => {
  for (const vendor of ['anycubic', 'Anycubic', 'ANYCUBIC']) {
    assert.equal(printableFile('peca.gcode', vendor), true)
    for (const name of ['peca.3mf', 'peca%2e.gcode', './peca.gcode', '.'])
      assert.equal(printableFile(name, vendor), false, `${vendor} ${name}`)
  }
})

test('listing entries are never printable when identity or support is missing', () => {
  assert.equal(entry({ name: 'peca.gcode' }), true)
  assert.equal(entry({}), false)
  assert.equal(entry({ name: '' }), false)
  assert.equal(entry({ name: null }), false)
  assert.equal(entry({ name: 'peca.gcode', directory: true }), false)
  assert.equal(entry({ name: 'peca.gcode', printUnsupported: true }), false)
  // A nested listing path must not be reduced to its basename.
  assert.equal(entry({ name: 'pasta/peca.gcode' }), false)
})

test('a safe printRef does not make an unsafe displayed name printable', () => {
  const printRef = 'kobralink-library:abc'
  assert.equal(entry({ name: '../peca.gcode', printRef }), false)
  assert.equal(entry({ name: 'pasta/peca.gcode', printRef }), false)
})

const clock = { wall: 100_000, mono: 50_000 }
const keys: FarmKeyState = {
  kind: 'available',
  choices: [{ keyId: 'key', thumbprint: 'thumb' }],
  selected: 'key',
}
function row(printerKey = 'printer'): FarmRow {
  return {
    assignment: {
      assignmentId: 'assignment',
      agentId: 'agent',
      printerKey,
      status: 'active',
      connectorStatus: 'approved',
    },
    connection: 'authenticated',
    localOrigin: null,
    observation: {
      state: {
        printerKey,
        state: 'idle',
        observedAt: 99_000,
        controls: ['start_print'],
      },
      received: { wall: 99_000, mono: 49_000 },
      sourceClockComparable: true,
      historical: false,
    },
  }
}

test('missing observation reports unsupported start in pt-BR', () => {
  const missing = { ...row(), observation: undefined } as unknown as FarmRow
  assert.deepEqual(filesAvailability(missing, keys, true, clock), {
    available: false,
    reason: 'A impressora não anuncia suporte para iniciar impressão.',
  })
})

test('Kobra X stays read-only even when it advertises start_print', () => {
  assert.deepEqual(filesAvailability(row(), keys, true, clock), {
    available: true,
  })
  const result = filesAvailability(
    row(`kobra-x-${'A'.repeat(43)}`),
    keys,
    true,
    clock,
  )
  assert.equal(result.available, false)
  assert.match(result.available ? '' : result.reason, /somente em leitura/)
})

test('unrecognised outcomes stay uncertain and never claim success', () => {
  for (const outcome of ['', 'APPLIED', 'toString', '__proto__'])
    assert.equal(
      printOutcomeText(outcome as Parameters<typeof printOutcomeText>[0]),
      'Resultado desconhecido. Verifique a impressora antes de tentar novamente.',
      outcome,
    )
})
