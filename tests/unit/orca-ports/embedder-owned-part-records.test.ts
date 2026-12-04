// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
// Expected values were taken from the Python source (PART_NAME_RE, Package.embedder_parts, _top_z).
import { describe, expect, it } from 'vitest'
import {
  embedderOwnedParts,
  layerTagTopZ,
} from '../../../packages/shared/src/orca-embedder/embedder-owned-part-records'

const project = {
  objects: [
    {
      id: '3',
      parts: [
        {
          id: '1',
          name: 'Bracket',
          subtype: 'normal_part',
          file: '3D/Objects/a.model',
        },
        {
          id: '2',
          name: 'Embedder M6 magnet (embedded)',
          subtype: 'negative_part',
          file: '3D/Objects/a.model',
          bbox: [-3, -3, 1.5, 3, 3, 4.5],
        },
        { id: '4', name: 'Embedder fake (open)', subtype: 'modifier_part' },
        { id: '5', name: 'User hole', subtype: 'negative_part' },
      ],
    },
    {
      id: '7',
      parts: [
        {
          id: '8',
          name: 'Embedder a (open) (embedded)',
          subtype: 'negative_part',
          bbox: [],
        },
        { id: '8', name: 'Embedder x (open)\n', subtype: 'negative_part' },
        { id: '9', name: 'Embedder a\rb (open)', subtype: 'negative_part' },
        { id: '10', name: 'Embedder  (open)', subtype: 'negative_part' },
        { id: '11', name: 'embedder x (open)', subtype: 'negative_part' },
        { id: '12', name: 'Embedder x (closed)', subtype: 'negative_part' },
        { id: '13', name: 'Embedder x (open) ', subtype: 'negative_part' },
        { id: '14', name: 'Embedder no subtype (open)' },
        { id: '15', subtype: 'negative_part' },
      ],
    },
  ],
}

describe('embedder owned part records', () => {
  it('keeps only Embedder-named negative parts, in object then part order', () => {
    const result = embedderOwnedParts(project)
    expect(result).toEqual({
      ok: true,
      scannedParts: 13,
      records: [
        {
          id: '2',
          objectId: '3',
          name: 'Embedder M6 magnet (embedded)',
          label: 'M6 magnet',
          mode: 'embedded',
          file: '3D/Objects/a.model',
          localBounds: [-3, -3, 1.5, 3, 3, 4.5],
          localHeight: 3,
        },
        {
          id: '8',
          objectId: '7',
          name: 'Embedder a (open) (embedded)',
          label: 'a (open)',
          mode: 'embedded',
          file: null,
          localBounds: null,
          localHeight: null,
        },
        {
          id: '8',
          objectId: '7',
          name: 'Embedder x (open)\n',
          label: 'x',
          mode: 'open',
          file: null,
          localBounds: null,
          localHeight: null,
        },
        {
          id: '9',
          objectId: '7',
          name: 'Embedder a\rb (open)',
          label: 'a\rb',
          mode: 'open',
          file: null,
          localBounds: null,
          localHeight: null,
        },
      ],
    })
  })

  it('does not mutate the snapshot and freezes the records', () => {
    const before = JSON.stringify(project)
    const result = embedderOwnedParts(project)
    expect(JSON.stringify(project)).toBe(before)
    if (!result.ok) throw new Error('expected success')
    expect(Object.isFrozen(result.records)).toBe(true)
    expect(Object.isFrozen(result.records[0])).toBe(true)
  })

  it('returns no records for an empty project', () => {
    expect(embedderOwnedParts({ objects: [] })).toEqual({
      ok: true,
      records: [],
      scannedParts: 0,
    })
  })

  it('refuses malformed or missing snapshots with pt-BR messages', () => {
    expect(embedderOwnedParts(null)).toEqual({
      ok: false,
      code: 'malformed_snapshot',
      message: 'O instantâneo do projeto não tem a lista de objetos.',
    })
    expect(embedderOwnedParts({ objects: [{ id: '1' }] })).toEqual({
      ok: false,
      code: 'malformed_snapshot',
      message: 'Lista de peças ausente em objeto 1.',
    })
    expect(embedderOwnedParts({ objects: [{ id: '', parts: [] }] })).toEqual({
      ok: false,
      code: 'malformed_snapshot',
      message: 'Identificador ausente ou inválido em objeto 1.',
    })
    expect(
      embedderOwnedParts({
        objects: [{ id: '1', parts: [{ id: '2', name: 5 }] }],
      }),
    ).toEqual({
      ok: false,
      code: 'malformed_snapshot',
      message: 'Texto inválido em peça 1 do objeto 1.',
    })
    expect(
      embedderOwnedParts({
        objects: [{ id: '1', parts: [{ id: '2', bbox: [0, 0, 5, 1, 1, 1] }] }],
      }),
    ).toEqual({
      ok: false,
      code: 'malformed_bounds',
      message: 'Limites da malha inválidos em peça 1 do objeto 1.',
    })
    expect(
      embedderOwnedParts({
        objects: [{ id: '1', parts: [{ id: '2', bbox: [0, 0, 1] }] }],
      }),
    ).toMatchObject({
      ok: false,
      code: 'malformed_bounds',
    })
  })

  it('refuses duplicate object ids', () => {
    expect(
      embedderOwnedParts({
        objects: [
          { id: '1', parts: [] },
          { id: '1', parts: [] },
        ],
      }),
    ).toEqual({
      ok: false,
      code: 'duplicate_object',
      message: 'O objeto 1 aparece mais de uma vez.',
    })
  })

  it('bounds objects, parts and text length', () => {
    const objects = Array.from({ length: 1001 }, (_, i) => ({
      id: `o${i}`,
      parts: [],
    }))
    expect(embedderOwnedParts({ objects })).toMatchObject({
      ok: false,
      code: 'too_many_objects',
    })
    const parts = Array.from({ length: 10001 }, (_, i) => ({ id: `p${i}` }))
    expect(embedderOwnedParts({ objects: [{ id: '1', parts }] })).toMatchObject(
      {
        ok: false,
        code: 'too_many_parts',
      },
    )
    expect(
      embedderOwnedParts({
        objects: [{ id: '1', parts: [{ id: '2', name: 'x'.repeat(1025) }] }],
      }),
    ).toEqual({
      ok: false,
      code: 'text_too_long',
      message: 'Texto longo demais em peça 1 do objeto 1.',
    })
    expect(
      embedderOwnedParts({ objects: [{ id: 'x'.repeat(257), parts: [] }] }),
    ).toMatchObject({
      ok: false,
      code: 'text_too_long',
    })
  })
})

describe('embedder layer tag top_z', () => {
  it.each([
    ['<layer top_z="12.4" type="2"/>', 12.4, true],
    ["<layer top_z = '1_0.5'/>", 10.5, true],
    ['<layer top_z="&#49;.5"/>', 1.5, true],
    ['<layer top_z="&#x32;"/>', 2, true],
    ['<layer top_z=" 3 "/>', 3, true],
    ['<layer top_z="&nbsp;7"/>', 7, true],
    ['<layer top_z="1e2"/>', 100, true],
    ['<layer top_z=".5"/>', 0.5, true],
    ['<layer top_z="5."/>', 5, true],
    ['<layer top_z="-inf"/>', -Infinity, true],
    ['<layer type="2"/>', -Infinity, false],
    ['<layer top_z="abc"/>', -Infinity, false],
    ['<layer xtop_z="5"/>', -Infinity, false],
    ['<layer top_z="1__0"/>', -Infinity, false],
  ])('reads %s', (tag, topZ, known) => {
    expect(layerTagTopZ(tag)).toEqual({ ok: true, topZ, known })
  })

  it('refuses non-text and oversized tags', () => {
    expect(layerTagTopZ(3)).toEqual({
      ok: false,
      code: 'malformed_snapshot',
      message: 'A marcação da camada não é um texto.',
    })
    expect(
      layerTagTopZ(`<layer top_z="1" extra="${'x'.repeat(4096)}"/>`),
    ).toEqual({
      ok: false,
      code: 'text_too_long',
      message: 'A marcação da camada é longa demais.',
    })
  })
})
