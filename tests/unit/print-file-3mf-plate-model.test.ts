// Synthetic fixtures for the strict 3MF plate/model reader (profile plate-model-v1).
//
// Provenance: semantics checked against the vendored primary reference
// third_party/orca-ports/organizer-shape-bounds/shape_arrange.py at
// bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
// (file SHA-256 cbe5b79742bc03a9c846d574bc263681c597a5dfdab47b3dfe66d09af9cc7117,
// GPL-3.0-or-later) and the 3MF core specification (namespace 2015/02) with the
// production extension (namespace 2015/06). Every fixture below is original,
// hand-written XML/JSON built in-test; no upstream code, model or owner data is
// copied. These are not slicer or hardware round trips. Expected numbers are
// literal values worked out by hand, never recomputed through the reader.

import { crc32, deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readPlateModel,
  type PlateModelOptions,
  type PlateModelResult,
} from '../../packages/shared/src/print-file/3mf-plate-model.ts'
import {
  bufferSource,
  type ZipSource,
} from '../../packages/shared/src/print-file/zip.ts'

type Files = Record<string, string | Uint8Array>

function buildZip(files: Files, stored = false): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const body = stored ? data : deflateRawSync(data)
    const method = stored ? 0 : 8
    const name = Buffer.from(path)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(method, 10)
    header.writeUInt32LE(crc32(data), 16)
    header.writeUInt32LE(body.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(offset, 42)
    central.push(header, name)
    parts.push(local, name, body)
    offset += 30 + name.length + body.length
  }
  const directory = Buffer.concat(central)
  const count = Object.keys(files).length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(count, 8)
  eocd.writeUInt16LE(count, 10)
  eocd.writeUInt32LE(directory.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, eocd])
}

const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'
const PROD = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06'
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'
const DECL = '<?xml version="1.0" encoding="UTF-8"?>\n'

const uuid = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

function rootRels(extra = '', target = '/3D/3dmodel.model'): string {
  return `${DECL}<Relationships xmlns="${RELS}"><Relationship Target="${target}" Id="rel-1" Type="${MODEL_REL}"/>${extra}</Relationships>`
}

function modelRels(targets: readonly string[]): string {
  const rels = targets
    .map(
      (target, i) =>
        `<Relationship Target="${target}" Id="rel-${i + 1}" Type="${MODEL_REL}"/>`,
    )
    .join('')
  return `${DECL}<Relationships xmlns="${RELS}">${rels}</Relationships>`
}

/** Box mesh object: eight corners, two triangles. */
function box(
  id: number,
  [x0, y0, z0]: readonly [number, number, number],
  [x1, y1, z1]: readonly [number, number, number],
  extra = '',
): string {
  const corners = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ]
  const vertices = corners
    .map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`)
    .join('')
  return `<object id="${id}" p:UUID="${uuid(id)}" type="model"${extra}><mesh><vertices>${vertices}</vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="4" v2="5" v3="6" paint_color="4"/></triangles></mesh></object>`
}

function model(resources: string, build: string, rootAttrs = ''): string {
  return `${DECL}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="${PROD}" requiredextensions="p"${rootAttrs}>
 <metadata name="Application">synthetic fixture</metadata>
 <resources>${resources}</resources>
 <build p:UUID="${uuid(900)}">${build}</build>
</model>`
}

function item(
  objectId: number,
  transform: string | null,
  n: number,
  extra = '',
): string {
  const t = transform === null ? '' : ` transform="${transform}"`
  return `<item objectid="${objectId}" p:UUID="${uuid(1000 + n)}"${t}${extra}/>`
}

const BED = ['0x0', '200x0', '200x180', '0x180']

function project(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    printable_area: BED,
    bed_exclude_area: ['0x0', '20x0', '20x15', '0x15'],
    print_sequence: 'by layer',
    extruder_clearance_radius: '35',
    enable_prime_tower: '0',
    ...overrides,
  })
}

function plate(id: number | null, extra = ''): string {
  const pid = id === null ? '' : `<metadata key="plater_id" value="${id}"/>`
  return `<plate>${pid}${extra}</plate>`
}

// Object 1 lives in a production part; object 2 is its component wrapper,
// translated by (5, 5, 0): local XY bounds [5,15]x[5,25].
const SUB_PART = `${DECL}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}" xmlns:p="${PROD}" requiredextensions="p"><resources>${box(1, [0, 0, 0], [10, 20, 5])}</resources><build/></model>`

const ROTATE_90_AT_400_50 = '0 1 0 -1 0 0 0 0 1 400 50 0'

/** Two plates (origins (0,0) and (240,0)), five build items. */
function twoPlateFiles(): Files {
  const resources =
    `<object id="2" p:UUID="${uuid(2)}" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" p:UUID="${uuid(20)}" transform="1 0 0 0 1 0 0 0 1 5 5 0"/></components></object>` +
    box(3, [0, 0, 0], [4, 4, 4])
  const build = [
    item(2, '1 0 0 0 1 0 0 0 1 20 30 0', 0),
    item(3, '1 0 0 0 1 0 0 0 1 250 10 0', 1, ' printable="1"'),
    item(3, '1 0 0 0 1 0 0 0 1 300 100 0', 2),
    item(2, ROTATE_90_AT_400_50, 3, ' printable="0"'),
    item(3, '1 0 0 0 1 0 0 0 1 1000 1000 0', 4),
  ].join('\n  ')
  // Stale model_instance records claim object 3 sits on plate 1; membership
  // must come from geometry instead.
  const settings = `${DECL}<config>
 <object id="2"><metadata key="name" value="Suporte"/><part id="1" subtype="normal_part"><metadata key="name" value="peça"/><slic3rpe:text font="Sans" text="não lido"><slic3rpe:shape d="M0 0"/></slic3rpe:text></part></object>
 <object id="3"><metadata key="name" value="Cubo"/></object>
 ${plate(1, '<model_instance><metadata key="object_id" value="3"/><metadata key="instance_id" value="0"/></model_instance>')}
 ${plate(2, '<metadata key="print_sequence" value="by object"/>')}
 <assemble><assemble_item object_id="2" instance_id="0" transform="1 0 0 0 1 0 0 0 1 0 0 0" offset="0 0 0"/></assemble>
</config>`
  return {
    '[Content_Types].xml': `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    '_rels/.rels': rootRels(
      `<Relationship Target="/Metadata/plate_1.png" Id="rel-2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>`,
    ),
    '3D/_rels/3dmodel.model.rels': modelRels(['/3D/Objects/object_1.model']),
    '3D/3dmodel.model': model(resources, build),
    '3D/Objects/object_1.model': SUB_PART,
    'Metadata/model_settings.config': settings,
    'Metadata/project_settings.config': project(),
    'Metadata/plate_1.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    'Metadata/plate_2.gcode': '; synthetic\n',
  }
}

/** Design fixture: four plates, one object on plate 4. */
function fourPlateFiles(): Files {
  return {
    '_rels/.rels': rootRels(),
    '3D/3dmodel.model': model(
      box(1, [0, 0, 0], [30, 10, 4]),
      item(1, '1 0 0 0 1 0 0 0 1 250 -200 2', 0),
    ),
    'Metadata/model_settings.config': `${DECL}<config>${[1, 2, 3, 4].map((n) => plate(n)).join('')}</config>`,
    'Metadata/project_settings.config': project(),
  }
}

const sources: Buffer[] = []

async function read(
  files: Files | Buffer,
  plateNumber: number,
  options: PlateModelOptions = {},
): Promise<PlateModelResult> {
  const bytes = Buffer.isBuffer(files) ? files : buildZip(files)
  const before = Buffer.from(bytes)
  const result = await readPlateModel(
    bufferSource(bytes),
    { plate: plateNumber },
    options,
  )
  expect(bytes.equals(before)).toBe(true)
  sources.push(bytes)
  return result
}

async function refusal(
  files: Files | Buffer,
  plateNumber = 1,
  options: PlateModelOptions = {},
): Promise<string> {
  const result = await read(files, plateNumber, options)
  if (result.ok) throw new Error('expected a refusal')
  expect(result.reason.length).toBeGreaterThan(0)
  return result.code
}

function withFile(base: Files, name: string, content: string): Files {
  return { ...base, [name]: content }
}

function without(base: Files, name: string): Files {
  return Object.fromEntries(
    Object.entries(base).filter(([key]) => key !== name),
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('readPlateModel: identified plate model', () => {
  it('reads plate 2 of the production fixture with exact keys, bounds and facts', async () => {
    const result = await read(twoPlateFiles(), 2)
    expect(result).toEqual({
      ok: true,
      model: {
        profile: 'plate-model-v1',
        plate: 2,
        plateCount: 2,
        bedMm: { minX: 0, minY: 0, maxX: 200, maxY: 180 },
        plateOriginMm: [240, 0],
        blockedMm: [{ minX: 0, minY: 0, maxX: 20, maxY: 15 }],
        printSequence: 'by-object',
        printSequenceSource: 'plate',
        clearanceMm: 35,
        items: [
          {
            key: { buildIndex: 1, objectId: '3', occurrence: 0, name: 'Cubo' },
            printable: true,
            transform: [1, 0, 0, 250, 0, 1, 0, 10, 0, 0, 1, 0, 0, 0, 0, 1],
            worldBoundsMm: { minX: 250, minY: 10, maxX: 254, maxY: 14 },
            vertexCount: 8,
          },
          {
            key: { buildIndex: 2, objectId: '3', occurrence: 1, name: 'Cubo' },
            printable: true,
            transform: [1, 0, 0, 300, 0, 1, 0, 100, 0, 0, 1, 0, 0, 0, 0, 1],
            worldBoundsMm: { minX: 300, minY: 100, maxX: 304, maxY: 104 },
            vertexCount: 8,
          },
          {
            key: {
              buildIndex: 3,
              objectId: '2',
              occurrence: 1,
              name: 'Suporte',
            },
            printable: false,
            transform: [0, -1, 0, 400, 1, 0, 0, 50, 0, 0, 1, 0, 0, 0, 0, 1],
            worldBoundsMm: { minX: 375, minY: 55, maxX: 395, maxY: 65 },
            vertexCount: 8,
          },
        ],
        facts: {
          sliced: true,
          assemble: true,
          primeTower: 'disabled',
          buildItemCount: 5,
          otherPlateItemCount: 1,
          offPlateItemCount: 1,
          nonPrintableOnPlateCount: 1,
          entryNames: [
            '[Content_Types].xml',
            '_rels/.rels',
            '3D/_rels/3dmodel.model.rels',
            '3D/3dmodel.model',
            '3D/Objects/object_1.model',
            'Metadata/model_settings.config',
            'Metadata/project_settings.config',
            'Metadata/plate_1.png',
            'Metadata/plate_2.gcode',
          ],
        },
      },
    })
  })

  it('assigns the component item to plate 1 by geometry despite stale records', async () => {
    const result = await read(twoPlateFiles(), 1)
    if (!result.ok) throw new Error(result.code)
    expect(result.model.plateOriginMm).toEqual([0, 0])
    expect(result.model.printSequence).toBe('by-layer')
    expect(result.model.printSequenceSource).toBe('project')
    expect(result.model.clearanceMm).toBe(0)
    expect(result.model.facts.sliced).toBe(false)
    expect(result.model.facts.otherPlateItemCount).toBe(3)
    expect(result.model.items).toEqual([
      {
        key: { buildIndex: 0, objectId: '2', occurrence: 0, name: 'Suporte' },
        printable: true,
        transform: [1, 0, 0, 20, 0, 1, 0, 30, 0, 0, 1, 0, 0, 0, 0, 1],
        worldBoundsMm: { minX: 25, minY: 35, maxX: 35, maxY: 55 },
        vertexCount: 8,
      },
    ])
  })

  it('reports the four-plate design fixture on plate 4 at origin (240, -216)', async () => {
    const result = await read(fourPlateFiles(), 4)
    if (!result.ok) throw new Error(result.code)
    expect(result.model.plateCount).toBe(4)
    expect(result.model.plateOriginMm).toEqual([240, -216])
    expect(result.model.items).toEqual([
      {
        key: { buildIndex: 0, objectId: '1', occurrence: 0, name: '' },
        printable: true,
        transform: [1, 0, 0, 250, 0, 1, 0, -200, 0, 0, 1, 2, 0, 0, 0, 1],
        worldBoundsMm: { minX: 250, minY: -200, maxX: 280, maxY: -190 },
        vertexCount: 8,
      },
    ])
    expect(result.model.facts.primeTower).toBe('disabled')
    expect(result.model.facts.assemble).toBe(false)
  })

  it('treats a project without plate records as one plate and reads stored entries unchanged', async () => {
    const files = without(fourPlateFiles(), 'Metadata/model_settings.config')
    const bytes = buildZip(
      withFile(
        files,
        '3D/3dmodel.model',
        model(
          box(1, [0, 0, 0], [30, 10, 4]),
          item(1, null, 0) + item(1, '1 0 0 0 1 0 0 0 1 50 60 0', 1),
        ),
      ),
      true,
    )
    const result = await read(bytes, 1)
    if (!result.ok) throw new Error(result.code)
    expect(result.model.plateCount).toBe(1)
    expect(result.model.items.map((i) => i.worldBoundsMm)).toEqual([
      { minX: 0, minY: 0, maxX: 30, maxY: 10 },
      { minX: 50, minY: 60, maxX: 80, maxY: 70 },
    ])
    expect(result.model.items.map((i) => i.key.occurrence)).toEqual([0, 1])
  })

  it('reports a possible prime tower', async () => {
    const files = withFile(
      fourPlateFiles(),
      'Metadata/project_settings.config',
      project({ enable_prime_tower: '1' }),
    )
    const result = await read(files, 4)
    if (!result.ok) throw new Error(result.code)
    expect(result.model.facts.primeTower).toBe('possible')
  })
})

describe('readPlateModel: refusals', () => {
  const base = twoPlateFiles
  const root = (resources: string, build: string, attrs = ''): Files =>
    withFile(base(), '3D/3dmodel.model', model(resources, build, attrs))
  const okBuild = item(3, '1 0 0 0 1 0 0 0 1 20 20 0', 0)
  const cube = box(3, [0, 0, 0], [4, 4, 4])

  it('refuses invalid requests and raised limits', async () => {
    expect(await refusal(base(), 0)).toBe('invalid-request')
    expect(await refusal(base(), 1.5)).toBe('invalid-request')
    expect(
      await refusal(base(), 1, { limits: { maxVertices: 2_000_001 } }),
    ).toBe('invalid-request')
  })

  it('refuses unreadable archives', async () => {
    expect(await refusal(Buffer.from('not a zip at all, just text'))).toBe(
      'unreadable-archive',
    )
  })

  it('refuses unsupported relationships', async () => {
    const cover = `<Relationship Target="/Metadata/plate_1.png" Id="rel-9" Type="http://schemas.bambulab.com/package/2021/cover-thumbnail-middle"/>`
    expect(
      await refusal(withFile(base(), '_rels/.rels', rootRels(cover))),
    ).toBe('unsupported-relationship')
    const external = `<Relationship Target="/Metadata/plate_1.png" Id="rel-9" TargetMode="External" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>`
    expect(
      await refusal(withFile(base(), '_rels/.rels', rootRels(external))),
    ).toBe('unsupported-relationship')
    expect(
      await refusal(
        withFile(
          base(),
          '3D/_rels/3dmodel.model.rels',
          modelRels(['/Metadata/project_settings.config']),
        ),
      ),
    ).toBe('unsupported-relationship')
  })

  it('refuses a missing start part', async () => {
    expect(await refusal(without(base(), '3D/3dmodel.model'))).toBe(
      'missing-model',
    )
    expect(await refusal(without(base(), '_rels/.rels'))).toBe('missing-model')
  })

  it('refuses malformed XML', async () => {
    expect(
      await refusal(
        withFile(
          base(),
          '3D/3dmodel.model',
          `<model xmlns="${CORE}"><resources></build>`,
        ),
      ),
    ).toBe('malformed-xml')
    expect(
      await refusal(
        withFile(base(), '3D/3dmodel.model', model(cube, okBuild, '\u0001')),
      ),
    ).toBe('malformed-xml')
    const badUtf8 = Buffer.concat([
      Buffer.from(model(cube, okBuild).slice(0, 60)),
      Buffer.from([0xc3, 0x28]),
    ])
    expect(
      await refusal(buildZip({ ...base(), '3D/3dmodel.model': badUtf8 })),
    ).toBe('malformed-xml')
    // An undeclared prefix is never tolerated in geometry.
    expect(await refusal(root(cube + '<slic3rpe:text/>', okBuild))).toBe(
      'malformed-xml',
    )
    // Only the documented slic3rpe elements may be skipped in model_settings.
    expect(
      await refusal(
        withFile(
          base(),
          'Metadata/model_settings.config',
          `<config><slic3rpe:volume/>${plate(1)}${plate(2)}</config>`,
        ),
      ),
    ).toBe('malformed-xml')
    expect(
      await refusal(
        withFile(
          base(),
          'Metadata/model_settings.config',
          `<config><other:text/>${plate(1)}${plate(2)}</config>`,
        ),
      ),
    ).toBe('malformed-xml')
    expect(
      await refusal(root(cube.replace('x="0"', 'x="&bogus;"'), okBuild)),
    ).toBe('malformed-xml')
  })

  it('refuses DOCTYPE, entities, CDATA and processing instructions', async () => {
    const doctype = `<?xml version="1.0"?><!DOCTYPE model [<!ENTITY a "aaaa">]><model>&a;</model>`
    expect(await refusal(withFile(base(), '3D/3dmodel.model', doctype))).toBe(
      'unsupported-xml',
    )
    expect(
      await refusal(
        withFile(
          base(),
          '3D/3dmodel.model',
          model(cube, okBuild).replace(
            '<metadata name="Application">synthetic fixture</metadata>',
            '<metadata name="Application"><![CDATA[x]]></metadata>',
          ),
        ),
      ),
    ).toBe('unsupported-xml')
    expect(
      await refusal(
        withFile(
          base(),
          '3D/3dmodel.model',
          model(cube, okBuild).replace('<resources>', '<?pi x?><resources>'),
        ),
      ),
    ).toBe('unsupported-xml')
  })

  it('refuses unsupported units', async () => {
    expect(
      await refusal(
        withFile(
          base(),
          '3D/3dmodel.model',
          model(cube, okBuild).replace('unit="millimeter"', 'unit="inch"'),
        ),
      ),
    ).toBe('unsupported-unit')
    expect(
      await refusal(
        withFile(
          base(),
          '3D/Objects/object_1.model',
          SUB_PART.replace('unit="millimeter"', 'unit="micron"'),
        ),
      ),
    ).toBe('unsupported-unit')
  })

  it('refuses unsupported extensions', async () => {
    const materials = ` xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"`
    expect(
      await refusal(
        withFile(
          base(),
          '3D/3dmodel.model',
          model(cube, okBuild, materials).replace(
            'requiredextensions="p"',
            'requiredextensions="p m"',
          ),
        ),
      ),
    ).toBe('unsupported-extension')
    expect(
      await refusal(root(cube + '<m:colorgroup id="9"/>', okBuild, materials)),
    ).toBe('unsupported-extension')
  })

  it('refuses attributes outside the allow-list', async () => {
    expect(
      await refusal(root(cube.replace('type="model"', 'pid="5"'), okBuild)),
    ).toBe('unsupported-attribute')
    expect(
      await refusal(root(cube, item(3, null, 0, ' printable="false"'))),
    ).toBe('unsupported-attribute')
    expect(
      await refusal(
        root(cube, okBuild.replace('<item', '<item BambuStudio:flag="1"')),
      ),
    ).toBe('unsupported-attribute')
  })

  it('refuses unsupported objects', async () => {
    expect(await refusal(root(`<basematerials id="9"/>${cube}`, okBuild))).toBe(
      'unsupported-object',
    )
    expect(
      await refusal(
        root(cube.replace('type="model"', 'type="support"'), okBuild),
      ),
    ).toBe('unsupported-object')
    expect(await refusal(root(cube.replace('v3="2"', 'v3="8"'), okBuild))).toBe(
      'unsupported-object',
    )
  })

  it('refuses nested component levels', async () => {
    const nested =
      cube +
      `<object id="4" type="model"><components><component objectid="3"/></components></object>` +
      `<object id="5" type="model"><components><component objectid="4"/></components></object>`
    expect(await refusal(root(nested, item(5, null, 0)))).toBe(
      'unsupported-component',
    )
  })

  it('refuses duplicate identities', async () => {
    expect(
      await refusal(root(cube + cube.replace(uuid(3), uuid(33)), okBuild)),
    ).toBe('duplicate-identity')
    expect(await refusal(root(cube, okBuild + item(3, null, 0)))).toBe(
      'duplicate-identity',
    )
  })

  it('refuses unresolved references', async () => {
    expect(await refusal(root(cube, item(99, null, 0)))).toBe(
      'missing-reference',
    )
    const ghost = `<object id="4" type="model"><components><component p:path="/3D/Objects/missing.model" objectid="1"/></components></object>`
    expect(await refusal(root(cube + ghost, okBuild))).toBe('missing-reference')
  })

  it('refuses non-finite input and composed coordinates', async () => {
    expect(await refusal(root(cube.replace('x="0"', 'x="nan"'), okBuild))).toBe(
      'non-finite-number',
    )
    expect(
      await refusal(root(cube, item(3, '1 0 0 0 1 0 0 0 1 20 20', 0))),
    ).toBe('non-finite-number')
    expect(
      await refusal(root(cube, item(3, '1 0 0 0 1 0 0 0 1 20 inf 0', 0))),
    ).toBe('non-finite-number')
    const huge = box(3, [0, 0, 0], [1e308, 4, 4])
    expect(
      await refusal(root(huge, item(3, '10 0 0 0 1 0 0 0 1 0 0 0', 0))),
    ).toBe('non-finite-number')
  })

  it('refuses invalid project settings', async () => {
    expect(
      await refusal(
        withFile(
          base(),
          'Metadata/project_settings.config',
          '{"printable_area": [',
        ),
      ),
    ).toBe('invalid-config')
    expect(
      await refusal(
        withFile(
          base(),
          'Metadata/project_settings.config',
          project({ enable_prime_tower: 'maybe' }),
        ),
      ),
    ).toBe('invalid-config')
  })

  it('refuses missing bed geometry without a default bed', async () => {
    expect(
      await refusal(without(base(), 'Metadata/project_settings.config')),
    ).toBe('missing-bed')
    expect(
      await refusal(
        withFile(
          base(),
          'Metadata/project_settings.config',
          project({ printable_area: undefined }),
        ),
      ),
    ).toBe('missing-bed')
  })

  it('refuses unsupported bed shapes', async () => {
    const shape = (area: unknown): Files =>
      withFile(
        base(),
        'Metadata/project_settings.config',
        project({ printable_area: area }),
      )
    expect(await refusal(shape(['0x0', '200x0', '210x180', '0x180']))).toBe(
      'unsupported-bed',
    )
    expect(
      await refusal(shape(['0x0', '200x0', '200x180', '0x180', '0x90'])),
    ).toBe('unsupported-bed')
    expect(await refusal(shape(['0x0', '200x0', '200xinf', '0x180']))).toBe(
      'unsupported-bed',
    )
    expect(await refusal(shape(['0x0', '0x0', '0x0', '0x0']))).toBe(
      'unsupported-bed',
    )
  })

  it('refuses invalid plate lists', async () => {
    const plates = (body: string): Files =>
      withFile(
        base(),
        'Metadata/model_settings.config',
        `<config>${body}</config>`,
      )
    expect(await refusal(plates(plate(1) + plate(3)))).toBe('invalid-plates')
    expect(await refusal(plates(plate(1) + plate(1)))).toBe('invalid-plates')
    expect(await refusal(plates(plate(1) + plate(null)))).toBe('invalid-plates')
  })

  it('refuses a plate that does not exist', async () => {
    expect(await refusal(base(), 3)).toBe('plate-not-found')
  })

  it('refuses unknown sequence or clearance', async () => {
    const settings = (overrides: Record<string, unknown>): Files =>
      withFile(base(), 'Metadata/project_settings.config', project(overrides))
    expect(
      await refusal(
        settings({
          extruder_clearance_radius: undefined,
          extruder_clearance_max_radius: undefined,
        }),
        2,
      ),
    ).toBe('unknown-clearance')
    expect(
      await refusal(settings({ extruder_clearance_radius: '-1' }), 2),
    ).toBe('unknown-clearance')
    expect(await refusal(settings({ print_sequence: 'by default' }), 1)).toBe(
      'unknown-clearance',
    )
  })

  it('refuses modifier parts in mixed and modifier-only component objects', async () => {
    const wrapper = `<object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1"/><component objectid="3"/></components></object>`
    const mixed = root(wrapper + cube, item(2, null, 0))
    const settings = (parts: string): string =>
      `<config><object id="2">${parts}</object>${plate(1)}${plate(2)}</config>`
    expect(
      await refusal(
        withFile(
          mixed,
          'Metadata/model_settings.config',
          settings(
            '<part id="1" subtype="normal_part"/><part id="3" subtype="modifier"/>',
          ),
        ),
      ),
    ).toBe('unsupported-part-subtype')
    const modifierOnly = root(
      wrapper.replace('<component objectid="3"/>', ''),
      item(2, null, 0),
    )
    expect(
      await refusal(
        withFile(
          modifierOnly,
          'Metadata/model_settings.config',
          settings('<part id="1" subtype="modifier"/>'),
        ),
      ),
    ).toBe('unsupported-part-subtype')
    // A matching part ID under a different top object must not affect object 2.
    const unrelated = `<config><object id="3"><part id="1" subtype="modifier"/></object>${plate(1)}${plate(2)}</config>`
    const result = await read(
      withFile(modifierOnly, 'Metadata/model_settings.config', unrelated),
      1,
    )
    if (!result.ok) throw new Error(result.code)
    expect(result.model.items[0]?.worldBoundsMm).toEqual({
      minX: 0,
      minY: 0,
      maxX: 10,
      maxY: 20,
    })
  })

  it('accepts explicit zero clearance and preserves the numeric-zero fallback rule', async () => {
    for (const radius of [0, '0', [0]]) {
      const files = withFile(
        base(),
        'Metadata/project_settings.config',
        project({
          extruder_clearance_radius: radius,
          extruder_clearance_max_radius: undefined,
        }),
      )
      const result = await read(files, 2)
      if (!result.ok) throw new Error(result.code)
      expect(result.model.clearanceMm).toBe(0)
    }
    for (const [radius, expected] of [
      [0, 9],
      ['0', 0],
      [[0], 0],
      [[4, 9], 9],
    ] as const) {
      const files = withFile(
        base(),
        'Metadata/project_settings.config',
        project({
          extruder_clearance_radius: radius,
          extruder_clearance_max_radius: 9,
        }),
      )
      const result = await read(files, 2)
      if (!result.ok) throw new Error(result.code)
      expect(result.model.clearanceMm).toBe(expected)
    }
    for (const radius of [null, -1, 'bad', 'Infinity', [1, -1], []]) {
      const files = withFile(
        base(),
        'Metadata/project_settings.config',
        project({
          extruder_clearance_radius: radius,
          extruder_clearance_max_radius: undefined,
        }),
      )
      expect(await refusal(files, 2)).toBe('unknown-clearance')
    }
  })

  it('refuses an item crossing a plate edge', async () => {
    expect(
      await refusal(root(cube, item(3, '1 0 0 0 1 0 0 0 1 198 20 0', 0))),
    ).toBe('item-crosses-plate')
  })

  it('refuses a plate without printable items', async () => {
    expect(await refusal(fourPlateFiles(), 1)).toBe('empty-plate')
    expect(
      await refusal(
        root(cube, item(3, '1 0 0 0 1 0 0 0 1 20 20 0', 0, ' printable="0"')),
      ),
    ).toBe('empty-plate')
  })
})

describe('readPlateModel: budgets and cancellation', () => {
  const limit = (
    limits: NonNullable<PlateModelOptions['limits']>,
    plateNumber = 2,
  ) => refusal(twoPlateFiles(), plateNumber, { limits })

  function repeatedComponents(copies: number, builds: number): Files {
    return withFile(
      fourPlateFiles(),
      '3D/3dmodel.model',
      model(
        box(1, [0, 0, 0], [10, 10, 1]) +
          `<object id="2" type="model"><components>${'<component objectid="1"/>'.repeat(copies)}</components></object>`,
        Array.from({ length: builds }, (_, n) =>
          item(2, '1 0 0 0 1 0 0 0 1 250 -200 2', n),
        ).join(''),
      ),
    )
  }

  it('rejects repeated expansion at a lowered transformed budget', async () => {
    expect(
      await refusal(repeatedComponents(20, 20), 4, {
        limits: { maxVertices: 16 },
      }),
    ).toBe('limit-exceeded')
  })

  it('can cancel while counting repeated component expansion', async () => {
    // The small XML has fewer than 65,536 tokens. Repeated build references
    // cross the traversal checkpoint before any instance matrices are allocated.
    const controller = new AbortController()
    const real = globalThis.setTimeout
    const yields = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((handler, timeout) => {
        controller.abort()
        return real(handler, timeout)
      })
    expect(
      await read(repeatedComponents(1000, 100), 4, {
        signal: controller.signal,
      }),
    ).toMatchObject({ ok: false, code: 'cancelled' })
    expect(yields).toHaveBeenCalledTimes(1)
  })

  it('validates unused component edges after all parts are available', async () => {
    const fixture = (components: string) =>
      withFile(
        fourPlateFiles(),
        '3D/3dmodel.model',
        model(
          box(1, [0, 0, 0], [30, 10, 4]) + components,
          item(1, '1 0 0 0 1 0 0 0 1 250 -200 2', 0),
        ),
      )
    expect(
      await refusal(
        fixture(
          '<object id="2" type="model"><components><component objectid="999"/></components></object>',
        ),
        4,
      ),
    ).toBe('missing-reference')
    expect(
      await refusal(
        fixture(
          '<object id="2" type="model"><components><component objectid="3"/></components></object><object id="3" type="model"><components><component objectid="1"/></components></object>',
        ),
        4,
      ),
    ).toBe('unsupported-component')
    // The existing production-part fixture is a forward edge from the root.
    expect((await read(twoPlateFiles(), 1)).ok).toBe(true)
  })

  it('bounds exclusion lists and validates even their last coordinate', async () => {
    const fixture = (points: string[]) =>
      withFile(
        fourPlateFiles(),
        'Metadata/project_settings.config',
        project({ bed_exclude_area: points }),
      )
    expect(
      await refusal(fixture(['0x0', '1x1', '2x2', '3x3']), 4, {
        limits: { maxVertices: 3 },
      }),
    ).toBe('limit-exceeded')
    expect(await refusal(fixture(['0x0', '1x1', 'invalid']), 4)).toBe(
      'unsupported-bed',
    )
    const points = Array.from({ length: 150_000 }, () => '0x0')
    points[149_999] = '20x15'
    const result = await read(fixture(points), 4)
    expect(result.ok).toBe(true)
    if (result.ok)
      expect(result.model.blockedMm).toEqual([
        { minX: 0, minY: 0, maxX: 20, maxY: 15 },
      ])
    points[149_999] = 'invalid'
    expect(await refusal(fixture(points), 4)).toBe('unsupported-bed')
  })

  it('can cancel during exclusion coordinate traversal', async () => {
    const files = withFile(
      fourPlateFiles(),
      'Metadata/project_settings.config',
      project({
        bed_exclude_area: Array.from({ length: 70_000 }, () => '0x0'),
      }),
    )
    const controller = new AbortController()
    const real = globalThis.setTimeout
    const yields = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((handler, timeout) => {
        controller.abort()
        return real(handler, timeout)
      })
    expect(await read(files, 4, { signal: controller.signal })).toMatchObject({
      ok: false,
      code: 'cancelled',
    })
    expect(yields).toHaveBeenCalledTimes(1)
  })

  it('enforces every lowered budget', async () => {
    expect(await limit({ maxPartBytes: 100 })).toBe('limit-exceeded')
    expect(await limit({ maxModelParts: 1 })).toBe('limit-exceeded')
    expect(await limit({ maxObjects: 2 })).toBe('limit-exceeded')
    expect(await limit({ maxBuildItems: 4 })).toBe('limit-exceeded')
    expect(await limit({ maxPlateItems: 2 })).toBe('limit-exceeded')
    expect(await limit({ maxXmlDepth: 4 })).toBe('limit-exceeded')
    expect(await limit({ maxAttributes: 4 })).toBe('limit-exceeded')
    expect(await limit({ maxAttributeValueBytes: 30 })).toBe('limit-exceeded')
    // 16 parsed vertices fit; 40 transformed vertices after expansion do not.
    expect(await limit({ maxVertices: 16 })).toBe('limit-exceeded')
    expect(await limit({ maxVertices: 15 })).toBe('limit-exceeded')
    const ok = await read(twoPlateFiles(), 2, {
      limits: { maxVertices: 40, maxPlateItems: 3, maxBuildItems: 5 },
    })
    expect(ok.ok).toBe(true)
  })

  it('returns cancelled before any read when already aborted', async () => {
    const bytes = buildZip(twoPlateFiles())
    const reads: number[] = []
    const source: ZipSource = {
      size: bytes.length,
      read: async (offset, length) => {
        reads.push(offset)
        return bytes.subarray(offset, offset + length)
      },
    }
    const controller = new AbortController()
    controller.abort()
    const result = await readPlateModel(
      source,
      { plate: 2 },
      {
        signal: controller.signal,
      },
    )
    expect(result).toMatchObject({ ok: false, code: 'cancelled' })
    expect(reads).toEqual([])
  })

  it('returns cancelled between reads', async () => {
    const bytes = buildZip(twoPlateFiles())
    const before = Buffer.from(bytes)
    const controller = new AbortController()
    let reads = 0
    const source: ZipSource = {
      size: bytes.length,
      read: async (offset, length) => {
        if (++reads === 3) controller.abort()
        return bytes.subarray(offset, offset + length)
      },
    }
    const result = await readPlateModel(
      source,
      { plate: 2 },
      {
        signal: controller.signal,
      },
    )
    expect(result).toMatchObject({ ok: false, code: 'cancelled' })
    expect(reads).toBe(3)
    expect(bytes.equals(before)).toBe(true)
  })

  it('returns cancelled during token work', async () => {
    // 70,000 comments are 70,000 tokens in a part well under 1 MiB, so the
    // first macrotask yield is the token checkpoint.
    const files = withFile(
      fourPlateFiles(),
      '3D/3dmodel.model',
      model(
        '<!---->'.repeat(70_000) + box(1, [0, 0, 0], [30, 10, 4]),
        item(1, '1 0 0 0 1 0 0 0 1 250 -200 2', 0),
      ),
    )
    const controller = new AbortController()
    const real = globalThis.setTimeout
    const yields = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((handler, timeout) => {
        controller.abort()
        return real(handler, timeout)
      })
    const result = await read(files, 4, { signal: controller.signal })
    expect(yields).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ ok: false, code: 'cancelled' })
  })

  it('leaves every source buffer byte-identical', () => {
    // read() compares each buffer with its copy; this checks it ran.
    expect(sources.length).toBeGreaterThan(40)
  })
})
