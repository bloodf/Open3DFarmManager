import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkCompatibility } from '../../packages/connector/src/files/compatibility.ts'
import { createPrinterProfiles } from '../../packages/connector/src/runtime/library-print-wiring.ts'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import type {
  CompatibilityMetadata,
  CompatibilityProfile,
} from '../../packages/shared/src/print-file/compatibility.ts'
import { parseGcodeMetadataText } from '../../packages/shared/src/print-file/metadata.ts'

// The Connector refuses a library print only on `block`. Missing information
// must therefore never read as `ok`, and never soften a known incompatibility.

const profile: CompatibilityProfile = {
  model: 'Modelo A',
  nozzleDiameters: [0.4],
  bedSize: { x: 220, y: 200, z: 250 },
}
const tool = { nozzleDiameter: 0.4, filamentType: 'PLA' }
const complete: CompatibilityMetadata = {
  format: 'gcode',
  printerModel: 'Modelo A',
  tools: [tool],
  boundingBox: { x: 220, y: 200, z: 250 },
}

function verdict(meta: CompatibilityMetadata, printer = profile) {
  const result = checkCompatibility(meta, printer, [])
  return {
    level: result.level,
    reasons: result.reasons.map((reason) => reason.level),
    messages: result.reasons.map((reason) => reason.message),
  }
}

test('complete matching metadata stays ok, including exact bed limits', () => {
  assert.deepEqual(verdict(complete), {
    level: 'ok',
    reasons: [],
    messages: [],
  })
})

test('a file or 3MF without metadata is never reported as ok', () => {
  assert.deepEqual(verdict({}).reasons, ['warn', 'warn'])
  assert.equal(verdict({}).level, 'warn')
  const threeMf = verdict({ format: '3mf' })
  assert.deepEqual(threeMf.reasons, ['warn', 'warn', 'warn'])
  assert.equal(threeMf.level, 'warn')
  const blankModel = verdict({ ...complete, printerModel: '' })
  assert.equal(blankModel.level, 'warn')
  assert.deepEqual(blankModel.messages, [
    'O arquivo não informa o modelo da impressora.',
  ])
})

test('missing metadata does not soften a known incompatibility', () => {
  const cases: CompatibilityMetadata[] = [
    { format: '3mf', sliced: false },
    { printerModel: 'Modelo C' },
    { tools: [{ nozzleDiameter: 0.6 }] },
    { tools: [{}, {}] },
    { boundingBox: { x: 221, y: 1 } },
  ]
  for (const meta of cases)
    assert.equal(verdict(meta).level, 'block', JSON.stringify(meta))
})

test('a tool without a nozzle does not hide a later tool mismatch', () => {
  const result = verdict(
    {
      ...complete,
      tools: [{ filamentType: 'PLA' }, { ...tool, nozzleDiameter: 0.6 }],
    },
    { ...profile, nozzleDiameters: [0.4, 0.4] },
  )
  assert.equal(result.level, 'block')
  assert.deepEqual(result.reasons, ['warn', 'block'])
  assert.match(result.messages[1]!, /ferramenta 2/)
})

test('unusable nozzle numbers never match the printer nozzle', () => {
  for (const nozzleDiameter of [Number.NaN, 0, -0.4, Infinity])
    assert.equal(
      verdict({ ...complete, tools: [{ ...tool, nozzleDiameter }] }).level,
      'block',
      String(nozzleDiameter),
    )
})

test('a profile without nozzles cannot accept a file that uses a tool', () => {
  const result = verdict(complete, { ...profile, nozzleDiameters: [] })
  assert.equal(result.level, 'block')
  assert.deepEqual(result.messages, [
    'A impressora não tem a ferramenta 1 exigida pelo arquivo.',
  ])
})

test('each bed axis is bounded independently, without rounding', () => {
  for (const boundingBox of [
    { x: 220.001, y: 200, z: 250 },
    // Fits the wider X axis but not Y: the axes are never swapped.
    { x: 200, y: 220, z: 250 },
    { x: 220, y: 200, z: 250.001 },
  ])
    assert.equal(
      verdict({ ...complete, boundingBox }).level,
      'block',
      JSON.stringify(boundingBox),
    )
})

test('malformed G-code values stay unknown and keep their tool position', () => {
  const meta = parseGcodeMetadataText(
    [
      '; printer_model = Modelo A',
      '; nozzle_diameter = abc,0.6',
      '; filament_type = ;PETG',
    ].join('\n'),
  )
  const oneTool = verdict(meta)
  assert.equal(oneTool.level, 'block')
  assert.match(oneTool.messages.at(-1)!, /ferramenta 2 exigida/)

  const twoTools = verdict(meta, { ...profile, nozzleDiameters: [0.4, 0.4] })
  assert.equal(twoTools.level, 'block')
  assert.deepEqual(twoTools.reasons, ['warn', 'warn', 'block'])
  assert.match(twoTools.messages[2]!, /bico da ferramenta 2 difere/)
})

test('G-code with only unusable values yields warnings, not ok', () => {
  const meta = parseGcodeMetadataText(
    ['; printer_model = ""', '; nozzle_diameter = -1', 'G28'].join('\n'),
  )
  assert.equal(verdict(meta).level, 'warn')
  assert.deepEqual(verdict(meta).reasons, ['warn', 'warn'])
})

const report = (extra: Record<string, unknown> = {}) =>
  PrinterState.parse({
    printerKey: 'printer-a',
    state: 'idle',
    observedAt: 1,
    progress: 0,
    ...extra,
  })

test('no profile exists until the printer itself reports its nozzles', () => {
  const profiles = createPrinterProfiles()
  assert.equal(profiles.read('printer-a'), undefined)
  profiles.observe(report({ identity: { model: 'Modelo A' } }))
  assert.equal(profiles.read('printer-a'), undefined)
  profiles.observe(report({ machine: { model: 'Modelo A' } }))
  assert.equal(profiles.read('printer-a'), undefined)
})

test('a reported profile is kept per printer and dropped when nozzles go', () => {
  const profiles = createPrinterProfiles()
  profiles.observe(
    report({
      identity: { model: 'Modelo A' },
      machine: { model: 'Modelo C', nozzleDiametersMm: [0.4] },
    }),
  )
  // Live reports omit `machine`; the last one reported still applies.
  profiles.observe(report({ identity: { model: 'Modelo A' } }))
  const known = profiles.read('printer-a')!
  assert.equal(verdict(complete, known).level, 'ok')
  assert.equal(
    verdict({ ...complete, printerModel: 'Modelo C' }, known).level,
    'block',
  )
  assert.equal(profiles.read('printer-b'), undefined)

  // A newer machine report replaces the old one instead of merging nozzles.
  profiles.observe(report({ machine: { model: 'Modelo A' } }))
  assert.equal(profiles.read('printer-a'), undefined)
})

test('a printer that names no model refuses a file that names one', () => {
  const profiles = createPrinterProfiles()
  profiles.observe(report({ machine: { nozzleDiametersMm: [0.4] } }))
  const unnamed = profiles.read('printer-a')!
  assert.equal(verdict(complete, unnamed).level, 'block')
  const anonymous = verdict({ tools: [tool] }, unnamed)
  assert.equal(anonymous.level, 'warn')
  assert.deepEqual(anonymous.reasons, ['warn'])
})
