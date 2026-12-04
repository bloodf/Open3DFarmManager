// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
// Expected values below were recorded from the upstream Python source on the same fixtures.
import { describe, expect, it } from 'vitest'
import {
  parseModelEntry,
  resolveMainModelEntry,
  resolveModelEntries,
  resolveModelReference,
  type ModelPackageSnapshot,
} from '../../../packages/shared/src/orca-embedder/embedder-model-entry-resolution.ts'

const NS =
  'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"'
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

const MAIN = `<?xml version="1.0"?><model unit="millimeter" ${NS}><resources>
<object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1.1" y="2" z="-3"/><vertex x="1e1" y=" 5 " z="1_0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
<object id="2"><components><component p:path="/3D/Objects/a%20b.model" objectid="7" transform="1 0 0 0 1 0 0 0 1 10 20 30"/><component objectid="1"/></components></object>
</resources><build><item objectid="2" printable="0" transform="2 0 0 0 3 0 0 0 4 5 6 7"/><item objectid="1"/></build></model>`
const SUB = `<model ${NS}><resources><object id="7"><mesh><vertices/><triangles/></mesh></object><object id="7"/></resources></model>`
const RELS =
  '<Relationships><Relationship Target="/3D/main.model" Id="r"/><Relationship Target="/3D/other.model"/></Relationships>'

function snap(
  docs: Record<string, string>,
  extraNames: string[] = [],
): ModelPackageSnapshot {
  return {
    names: [...Object.keys(docs), ...extraNames],
    documents: new Map(Object.entries(docs)),
  }
}

const project = snap({
  '_rels/.rels': RELS,
  '3D/main.model': MAIN,
  '3D/Objects/a b.model': SUB,
})

function single(xml: string, extra: Record<string, string> = {}) {
  return parseModelEntry(
    snap({ '3D/3dmodel.model': xml, ...extra }),
    '3D/3dmodel.model',
  )
}

describe('_main_name', () => {
  it('uses the first .model target of _rels/.rels', () => {
    expect(resolveMainModelEntry(project)).toEqual({
      ok: true,
      name: '3D/main.model',
    })
  })

  it('falls back to 3D/3dmodel.model without rels or without a .model target', () => {
    expect(resolveMainModelEntry(snap({ '3D/3dmodel.model': 'x' }))).toEqual({
      ok: true,
      name: '3D/3dmodel.model',
    })
    expect(
      resolveMainModelEntry(
        snap({
          '_rels/.rels': '<R Target="/Metadata/x.png"/>',
          '3D/3dmodel.model': 'x',
        }),
      ),
    ).toEqual({ ok: true, name: '3D/3dmodel.model' })
  })

  it('refuses a project without the model entry', () => {
    expect(resolveMainModelEntry(snap({ a: 'x' }))).toMatchObject({
      ok: false,
      code: 'no_model',
      detail: 'no 3D model in the project',
      message: 'O projeto não contém um modelo 3D.',
    })
  })

  it('refuses traversal targets and unsupplied rels text', () => {
    expect(
      resolveMainModelEntry(
        snap({ '_rels/.rels': '<R Target="../evil.model"/>' }, [
          '../evil.model',
        ]),
      ),
    ).toMatchObject({ ok: false, code: 'unsafe_entry', entry: '../evil.model' })
    expect(
      resolveMainModelEntry(snap({}, ['_rels/.rels', '3D/3dmodel.model'])),
    ).toMatchObject({
      ok: false,
      code: 'document_not_supplied',
      entry: '_rels/.rels',
    })
  })
})

describe('_resolve', () => {
  const names = ['_rels/.rels', '3D/main.model', '3D/Objects/a b.model']

  it('keeps the current file for a missing or empty path', () => {
    expect(resolveModelReference(null, 'cur', names)).toEqual({
      ok: true,
      name: 'cur',
    })
    expect(resolveModelReference('', 'cur', names)).toEqual({
      ok: true,
      name: 'cur',
    })
  })

  it('strips leading slashes and percent-decodes only when needed', () => {
    expect(resolveModelReference('//3D/main.model', 'cur', names)).toEqual({
      ok: true,
      name: '3D/main.model',
    })
    expect(
      resolveModelReference('/3D/Objects/a%20b.model', 'cur', names),
    ).toEqual({
      ok: true,
      name: '3D/Objects/a b.model',
    })
    expect(resolveModelReference('/a%20b', 'cur', ['a%20b', 'a b'])).toEqual({
      ok: true,
      name: 'a%20b',
    })
  })

  it('refuses missing and unsafe references', () => {
    expect(resolveModelReference('/3D/x.model', 'cur', names)).toMatchObject({
      ok: false,
      code: 'missing_model_file',
      entry: '3D/x.model',
      detail: '3D/x.model',
    })
    expect(
      resolveModelReference('/3D/../x.model', 'cur', ['x.model']),
    ).toMatchObject({
      ok: false,
      code: 'unsafe_entry',
    })
    expect(
      resolveModelReference('/3D/%2E%2E/x.model', 'cur', ['3D/../x.model']),
    ).toMatchObject({
      ok: false,
      code: 'unsafe_entry',
      entry: '3D/../x.model',
    })
  })
})

describe('_parse_model', () => {
  it('returns objects, components, items and order like the source', () => {
    const result = parseModelEntry(project, '3D/main.model')
    if (!result.ok) throw new Error(result.detail)
    const { objects, items, order } = result.model
    expect(order).toEqual(['1', '2'])
    expect(objects.get('1')).toEqual({
      mesh: {
        positions: [0, 0, 0, 1.100000023841858, 2, -3, 10, 5, 10],
        indices: [0, 1, 2],
        bbox: [0, 0, -3, 10, 5, 10],
      },
      components: [],
    })
    expect(objects.get('2')).toEqual({
      mesh: null,
      components: [
        {
          file: '3D/Objects/a b.model',
          objectId: '7',
          transform: [1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30, 0, 0, 0, 1],
          hasPath: true,
        },
        { file: '3D/main.model', objectId: '1', transform: I, hasPath: false },
      ],
    })
    expect(items).toEqual([
      {
        objectId: '2',
        transform: [2, 0, 0, 5, 0, 3, 0, 6, 0, 0, 4, 7, 0, 0, 0, 1],
        printable: false,
      },
      { objectId: '1', transform: I, printable: true },
    ])
  })

  it('keeps duplicate and missing ids the way the source dict and list do', () => {
    const result = single(
      `<model ${NS}><object id="1"/><object/><object id="1"><mesh/></object></model>`,
    )
    if (!result.ok) throw new Error(result.detail)
    expect(result.model.order).toEqual(['1', null, '1'])
    expect([...result.model.objects.entries()]).toEqual([
      ['1', { mesh: { positions: [], indices: [], bbox: [] }, components: [] }],
      [null, { mesh: null, components: [] }],
    ])
  })

  it('ignores elements outside the core namespace', () => {
    const result = single('<model unit="inch"><object id="1"/></model>')
    if (!result.ok) throw new Error(result.detail)
    expect(result.model).toEqual({ objects: new Map(), items: [], order: [] })
  })

  it.each([
    [
      `<model unit="inch" ${NS}/>`,
      'bad_unit',
      'unit inch is not supported; only millimetre files',
    ],
    [
      `<model unit="" ${NS}/>`,
      'bad_unit',
      'unit  is not supported; only millimetre files',
    ],
    [
      `<model ${NS}><object id="9"><mesh><vertex x="0" y="0" z="0"/><triangle v1="0" v2="0" v3="1"/></mesh></object></model>`,
      'bad_mesh',
      'object 9 has a triangle outside its vertices',
    ],
    [
      `<model ${NS}><object id="1"><component p:path="/3D/none.model" objectid="1"/></object></model>`,
      'missing_model_file',
      '3D/none.model',
    ],
    [
      `<model ${NS}><item objectid="1" transform="1 2 3"/></model>`,
      'bad_xml',
      '3D/3dmodel.model: a 3MF transform has 12 numbers',
    ],
  ])('refuses %s with the source code and detail', (xml, code, detail) => {
    expect(single(xml)).toMatchObject({
      ok: false,
      code,
      detail,
      entry: expect.any(String),
    })
  })

  it.each([
    `<model ${NS}><object></model>`,
    `<model ${NS}><object id="1"><mesh><triangle v1="-1" v2="0" v3="0"/></mesh></object></model>`,
    `<model ${NS}><vertex x="0" y="0" z="0"/></model>`,
    `<model ${NS}><object id="1"><mesh><vertex x="a" y="0" z="0"/></mesh></object></model>`,
    `<model ${NS}/><model ${NS}/>`,
    `<model ${NS} a="&e;"/>`,
    `<x:model ${NS}/>`,
    '',
  ])('refuses malformed model %#', (xml) => {
    expect(single(xml)).toMatchObject({
      ok: false,
      code: 'bad_xml',
      entry: '3D/3dmodel.model',
      message: 'Um arquivo de modelo do projeto está com XML inválido.',
    })
  })

  it('refuses DOCTYPE declarations (safety addition, the source accepts them)', () => {
    expect(
      single(`<!DOCTYPE m [<!ENTITY e "x">]><model ${NS}/>`),
    ).toMatchObject({
      ok: false,
      code: 'bad_xml',
    })
  })

  it('refuses an entry that is not in the snapshot', () => {
    expect(parseModelEntry(project, '3D/none.model')).toMatchObject({
      ok: false,
      code: 'missing_model_file',
    })
    expect(
      parseModelEntry(snap({}, ['3D/3dmodel.model']), '3D/3dmodel.model'),
    ).toMatchObject({
      ok: false,
      code: 'document_not_supplied',
    })
  })
})

describe('model loading loop of _read', () => {
  it('loads the main model and its referenced files once, in reference order', () => {
    const result = resolveModelEntries(project)
    if (!result.ok) throw new Error(result.detail)
    expect(result.main).toBe('3D/main.model')
    expect([...result.models.keys()]).toEqual([
      '3D/main.model',
      '3D/Objects/a b.model',
    ])
    expect(result.models.get('3D/Objects/a b.model')!.order).toEqual(['7', '7'])
    expect([
      ...result.models.get('3D/Objects/a b.model')!.objects.entries(),
    ]).toEqual([['7', { mesh: null, components: [] }]])
  })

  it('refuses cyclic component references (safety addition, the source does not check)', () => {
    const cyclic = snap({
      '3D/3dmodel.model': `<model ${NS}><object id="1"><component objectid="2"/></object><object id="2"><component objectid="1"/></object></model>`,
    })
    expect(resolveModelEntries(cyclic)).toMatchObject({
      ok: false,
      code: 'cyclic_reference',
      message: 'O projeto contém referências circulares entre objetos.',
    })
  })

  it('refuses invalid snapshots and oversized name lists', () => {
    expect(
      resolveModelEntries({
        names: 'x',
        documents: new Map(),
      } as unknown as ModelPackageSnapshot),
    ).toMatchObject({ ok: false, code: 'invalid_snapshot' })
    expect(
      resolveModelEntries({
        names: new Array<string>(65_537).fill('a'),
        documents: new Map(),
      }),
    ).toMatchObject({ ok: false, code: 'limit_exceeded' })
  })
})
