import assert from 'node:assert/strict'
import test from 'node:test'
import { printerIdentityView } from '../../apps/farm/app/utils/printer-identity-view.ts'

const missing = 'não identificado'
const unidentified = {
  model: missing,
  firmware: missing,
  compatibility: null,
}

test('absent identity is never presented as identified or qualified', () => {
  for (const identity of [
    null,
    undefined,
    {},
    { vendor: null, model: null, firmware: null },
    { vendor: '  ', model: '\t\n', firmware: '   ' },
  ]) {
    assert.deepEqual(printerIdentityView(identity), unidentified)
  }
})

test('a vendor without a model claims no catalog qualification', () => {
  // Each Klipper/Moonraker vendor token alone resolves to a catalog entry with
  // hardware-proven statuses, so the view must not rely on the vendor alone.
  for (const vendor of [
    'Klipper',
    'klipper',
    'Moonraker',
    'generic',
    'Anycubic',
    'Bambu Lab',
    'Qidi',
  ]) {
    for (const identity of [
      { vendor },
      { vendor, model: null },
      { vendor, model: '' },
      { vendor, model: '   ' },
    ]) {
      assert.deepEqual(
        printerIdentityView(identity),
        unidentified,
        JSON.stringify(identity),
      )
    }
  }
})

test('firmware reported without a model does not qualify a printer', () => {
  assert.deepEqual(
    printerIdentityView({ vendor: 'Klipper', firmware: ' v0.12.0 ' }),
    { model: missing, firmware: 'v0.12.0', compatibility: null },
  )
})

test('missing firmware stays explicit beside a model-level catalog entry', () => {
  const printer = { vendor: 'Bambu Lab', model: 'P2S' }
  for (const identity of [
    printer,
    { ...printer, firmware: null },
    { ...printer, firmware: '' },
    { ...printer, firmware: '  ' },
  ]) {
    const view = printerIdentityView(identity)
    assert.equal(view.model, 'P2S')
    assert.equal(view.firmware, missing)
    assert.equal(view.compatibility?.href, '/compatibilidade#bambu-p2s')
  }
})

test('an unknown or mismatched model borrows no other catalog entry', () => {
  for (const identity of [
    { model: 'Unknown' },
    { model: 'P2' },
    { model: 'P2S Pro' },
    { vendor: 'Anycubic', model: 'P2S' },
    { vendor: 'Bambu Lab', model: 'Kobra X' },
    { vendor: 'Acme', model: 'U1' },
    { model: '---' },
  ]) {
    assert.deepEqual(
      printerIdentityView(identity),
      { model: identity.model, firmware: missing, compatibility: null },
      JSON.stringify(identity),
    )
  }
})

test('observed fields are trimmed and labelled from the matched entry only', () => {
  const view = printerIdentityView({
    vendor: '  Anycubic ',
    model: '  Kobra X ',
    firmware: ' 9.9.9 ',
  })
  assert.equal(view.model, 'Kobra X')
  assert.equal(view.firmware, '9.9.9')
  assert.equal(view.compatibility?.href, '/compatibilidade#anycubic-kobra-x')
  assert.equal(view.compatibility?.label, 'Anycubic Kobra X')
  assert.deepEqual(
    view.compatibility?.statuses.map((status) => status.label),
    [
      'Telemetria',
      'Arquivos',
      'Câmera',
      'Materiais',
      'Pausar',
      'Retomar',
      'Cancelar',
    ],
  )
  for (const status of view.compatibility?.statuses ?? []) {
    assert.ok(status.value.length > 0, status.label)
  }
})

test('an explicit generic Klipper model keeps its catalog statuses', () => {
  const view = printerIdentityView({
    vendor: 'Klipper',
    model: 'Klipper + Moonraker genérico',
  })
  assert.equal(
    view.compatibility?.href,
    '/compatibilidade#klipper-generic-moonraker',
  )
  assert.deepEqual(view.compatibility?.statuses[0], {
    label: 'Telemetria',
    value: 'Comprovado em hardware',
  })
})

test('the view neither mutates its input nor remembers a previous printer', () => {
  const identity = Object.freeze({
    vendor: 'Bambu Lab',
    model: ' P2S ',
    firmware: ' 1.2 ',
  })
  assert.equal(printerIdentityView(identity).model, 'P2S')
  assert.deepEqual(identity, {
    vendor: 'Bambu Lab',
    model: ' P2S ',
    firmware: ' 1.2 ',
  })
  assert.deepEqual(printerIdentityView(null), unidentified)
})
