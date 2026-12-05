// Synthetic fixtures for the source-identifiable 3MF mesh read model
// (library-mesh-v1 over plate-model-v1), following the literal acceptance
// cases of docs/architecture/library-mesh-read-model.md. Every fixture is
// original hand-written XML/JSON built in-test; no upstream code, model or
// owner data is copied. Expected numbers are literal values worked out by
// hand, never recomputed through the reader.

import { crc32, deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readLibraryMeshModel,
  type LibraryMeshModel,
  type LibraryMeshOptions,
  type LibraryMeshResult,
} from '../../packages/shared/src/print-file/3mf-mesh-read-model.ts'
import { readPlateModel } from '../../packages/shared/src/print-file/3mf-plate-model.ts'
import {
  bufferSource,
  type ZipSource,
} from '../../packages/shared/src/print-file/zip.ts'

type Files = Record<string, string>

function buildZip(files: Files): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const body = deflateRawSync(data)
    const name = Buffer.from(path)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(8, 10)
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
const ROOT_PART = '3d/3dmodel.model'
const SUB_PART = '3d/objects/part.model'
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const TRIANGLE = [0, 0, 0, 3, 0, 0, 0, 3, 0]
const SIDE = [0, 0, 0, 3, 0, 0, 0, 0, 3]

const ROOT_RELS = `${DECL}<Relationships xmlns="${RELS}"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="${MODEL_REL}"/></Relationships>`
const PART_RELS = `${DECL}<Relationships xmlns="${RELS}"><Relationship Target="/3D/Objects/part.model" Id="rel-1" Type="${MODEL_REL}"/></Relationships>`

function mesh(
  id: number,
  positions: readonly (number | string)[],
  triangles: readonly (readonly (number | string)[])[] = [[0, 1, 2]],
): string {
  let vertices = ''
  for (let i = 0; i < positions.length; i += 3)
    vertices += `<vertex x="${positions[i]}" y="${positions[i + 1]}" z="${positions[i + 2]}"/>`
  const tris = triangles
    .map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`)
    .join('')
  return `<object id="${id}" type="model"><mesh><vertices>${vertices}</vertices><triangles>${tris}</triangles></mesh></object>`
}

function components(
  id: number,
  refs: readonly { objectId: number; path?: string; transform?: string }[],
): string {
  const body = refs
    .map(
      (ref) =>
        `<component objectid="${ref.objectId}"${ref.path === undefined ? '' : ` p:path="${ref.path}"`}${ref.transform === undefined ? '' : ` transform="${ref.transform}"`}/>`,
    )
    .join('')
  return `<object id="${id}" type="model"><components>${body}</components></object>`
}

function item(objectId: number, transform?: string, extra = ''): string {
  const t = transform === undefined ? '' : ` transform="${transform}"`
  return `<item objectid="${objectId}"${t}${extra}/>`
}

function model(resources: string, build: string, unit = 'millimeter'): string {
  return `${DECL}<model unit="${unit}" xml:lang="en-US" xmlns="${CORE}" xmlns:p="${PROD}" requiredextensions="p"><resources>${resources}</resources><build>${build}</build></model>`
}

const PROJECT = JSON.stringify({
  printable_area: ['0x0', '100x0', '100x100', '0x100'],
  print_sequence: 'by layer',
  enable_prime_tower: '0',
})

function files(rootModel: string, extra: Files = {}): Files {
  return {
    '_rels/.rels': ROOT_RELS,
    '3D/3dmodel.model': rootModel,
    'Metadata/project_settings.config': PROJECT,
    ...extra,
  }
}

const twoPlates = (): Files => ({
  'Metadata/model_settings.config': `${DECL}<config><plate><metadata key="plater_id" value="1"/></plate><plate><metadata key="plater_id" value="2"/></plate></config>`,
})

/** Case 1: direct triangle, mesh object 7, identity build. */
const directFiles = (): Files =>
  files(model(mesh(7, TRIANGLE), item(7, '1 0 0 0 1 0 0 0 1 0 0 0')))

/** Case 2: root object 10, component 0 targets mesh 7 in another part. */
function composedFiles(): Files {
  return files(
    model(
      components(10, [
        {
          objectId: 7,
          path: '/3D/Objects/part.model',
          transform: '1 0 0 0 1 0 0 0 1 2 0 0',
        },
      ]),
      item(10, '0 1 0 -1 0 0 0 0 1 10 20 0'),
    ),
    {
      '3D/_rels/3dmodel.model.rels': PART_RELS,
      '3D/Objects/part.model': model(mesh(7, TRIANGLE), ''),
    },
  )
}

/**
 * Case 3: two builds of root 10 on two plates. Component 1 repeats component
 * 0's target and matrix; component 2 targets a different mesh 7 in the root
 * part. Plate 2 origin is the existing plateOrigin value (120, 0) for a
 * 100 mm bed with two plates.
 */
function repeatedFiles(): Files {
  const toPart = {
    objectId: 7,
    path: '/3D/Objects/part.model',
    transform: '1 0 0 0 1 0 0 0 1 2 0 0',
  }
  return files(
    model(
      components(10, [toPart, toPart, { objectId: 7 }]) +
        mesh(7, [0, 0, 0, 4, 0, 0, 0, 4, 0]),
      item(10, '0 1 0 -1 0 0 0 0 1 10 20 0') +
        item(10, '0 1 0 -1 0 0 0 0 1 130 20 0'),
    ),
    {
      '3D/_rels/3dmodel.model.rels': PART_RELS,
      '3D/Objects/part.model': model(mesh(7, TRIANGLE), ''),
      ...twoPlates(),
    },
  )
}

const sources: Buffer[] = []

async function read(
  input: Files,
  plate = 1,
  options: LibraryMeshOptions = {},
  wrap: (source: ZipSource) => ZipSource = (source) => source,
): Promise<LibraryMeshResult> {
  const bytes = buildZip(input)
  const before = Buffer.from(bytes)
  const result = await readLibraryMeshModel(
    wrap(bufferSource(bytes)),
    { plate },
    options,
  )
  expect(bytes.equals(before)).toBe(true)
  sources.push(bytes)
  return result
}

async function ok(
  input: Files,
  plate = 1,
  options: LibraryMeshOptions = {},
): Promise<LibraryMeshModel> {
  const result = await read(input, plate, options)
  if (!result.ok) throw new Error(`expected success, got ${result.code}`)
  return result.model
}

async function refusal(
  input: Files,
  plate = 1,
  options: LibraryMeshOptions = {},
  wrap?: (source: ZipSource) => ZipSource,
): Promise<string> {
  const result = await read(input, plate, options, wrap)
  if (result.ok) throw new Error('expected a refusal')
  expect(result.reason.length).toBeGreaterThan(0)
  expect(result.reason).not.toMatch(/<|3dmodel|\//)
  return result.code
}

function corners(positions: readonly number[], t = 0): number[] {
  return positions.slice(t * 9, t * 9 + 9)
}

/** Right-hand cross product of a flat triangle, from its corners. */
function cross(p: readonly number[]): [number, number, number] {
  const [ax, ay, az, bx, by, bz, cx, cy, cz] = p as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const u = [bx - ax, by - ay, bz - az] as const
  const v = [cx - ax, cy - ay, cz - az] as const
  return [
    u[1] * v[2] - u[2] * v[1] + 0,
    u[2] * v[0] - u[0] * v[2] + 0,
    u[0] * v[1] - u[1] * v[0] + 0,
  ]
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('readLibraryMeshModel: literal geometry and identity', () => {
  it('case 1: reads a direct triangle with exact local, world and plate positions', async () => {
    const result = await read(directFiles())
    expect(result).toEqual({
      ok: true,
      model: {
        profile: 'library-mesh-v1',
        baseProfile: 'plate-model-v1',
        units: 'mm',
        binding: 'unbound',
        plate: 1,
        bedMm: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
        plateOriginMm: [0, 0],
        geometries: [
          {
            partKey: ROOT_PART,
            objectId: '7',
            positionsMm: TRIANGLE,
            indices: [0, 1, 2],
          },
        ],
        instances: [
          {
            key: {
              root: { buildIndex: 0, objectId: '7', occurrence: 0 },
              rootPartKey: ROOT_PART,
              component: { kind: 'direct' },
            },
            geometryIndex: 0,
            buildTransform: IDENTITY,
            componentTransform: IDENTITY,
            worldTransform: IDENTITY,
            plateTransform: IDENTITY,
            platePositionsMm: TRIANGLE,
          },
        ],
      },
    })
    if (!result.ok) return
    expect(result.model).not.toHaveProperty('sourceSHA')
    expect(result.model).not.toHaveProperty('versionId')
    expect(cross(result.model.instances[0]?.platePositionsMm ?? [])).toEqual([
      0, 0, 9,
    ])
  })

  it('case 2: composes build · component, keeping root and mesh identity apart', async () => {
    const m = await ok(composedFiles())
    expect(m.geometries).toEqual([
      {
        partKey: SUB_PART,
        objectId: '7',
        positionsMm: TRIANGLE,
        indices: [0, 1, 2],
      },
    ])
    expect(m.instances).toEqual([
      {
        key: {
          root: { buildIndex: 0, objectId: '10', occurrence: 0 },
          rootPartKey: ROOT_PART,
          component: {
            kind: 'component',
            componentIndex: 0,
            partKey: SUB_PART,
            objectId: '7',
          },
        },
        geometryIndex: 0,
        buildTransform: [0, -1, 0, 10, 1, 0, 0, 20, 0, 0, 1, 0, 0, 0, 0, 1],
        componentTransform: [1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        worldTransform: [0, -1, 0, 10, 1, 0, 0, 22, 0, 0, 1, 0, 0, 0, 0, 1],
        plateTransform: [0, -1, 0, 10, 1, 0, 0, 22, 0, 0, 1, 0, 0, 0, 0, 1],
        platePositionsMm: [10, 22, 0, 10, 25, 0, 7, 22, 0],
      },
    ])
  })

  it('case 3: keeps repeated builds, repeated components and same IDs in other parts distinct', async () => {
    const plate2 = await ok(repeatedFiles(), 2)
    expect(plate2.plateOriginMm).toEqual([120, 0])
    expect(plate2.geometries.map((g) => [g.partKey, g.objectId])).toEqual([
      [SUB_PART, '7'],
      [ROOT_PART, '7'],
    ])
    expect(plate2.geometries[1]?.positionsMm).toEqual([
      0, 0, 0, 4, 0, 0, 0, 4, 0,
    ])
    expect(plate2.instances.map((i) => [i.key, i.geometryIndex])).toEqual([
      [
        {
          root: { buildIndex: 1, objectId: '10', occurrence: 1 },
          rootPartKey: ROOT_PART,
          component: {
            kind: 'component',
            componentIndex: 0,
            partKey: SUB_PART,
            objectId: '7',
          },
        },
        0,
      ],
      [
        {
          root: { buildIndex: 1, objectId: '10', occurrence: 1 },
          rootPartKey: ROOT_PART,
          component: {
            kind: 'component',
            componentIndex: 1,
            partKey: SUB_PART,
            objectId: '7',
          },
        },
        0,
      ],
      [
        {
          root: { buildIndex: 1, objectId: '10', occurrence: 1 },
          rootPartKey: ROOT_PART,
          component: {
            kind: 'component',
            componentIndex: 2,
            partKey: ROOT_PART,
            objectId: '7',
          },
        },
        1,
      ],
    ])
    const [first, second, third] = plate2.instances
    expect(first?.worldTransform).toEqual([
      0, -1, 0, 130, 1, 0, 0, 22, 0, 0, 1, 0, 0, 0, 0, 1,
    ])
    expect(first?.plateTransform).toEqual([
      0, -1, 0, 10, 1, 0, 0, 22, 0, 0, 1, 0, 0, 0, 0, 1,
    ])
    expect(first?.platePositionsMm).toEqual([10, 22, 0, 10, 25, 0, 7, 22, 0])
    expect(second?.platePositionsMm).toEqual([10, 22, 0, 10, 25, 0, 7, 22, 0])
    expect(second?.componentTransform).toEqual(first?.componentTransform)
    expect(third?.platePositionsMm).toEqual([10, 20, 0, 10, 24, 0, 6, 20, 0])

    // Selecting plate 1 resolves only the first build, never the second.
    const plate1 = await ok(repeatedFiles(), 1)
    expect(plate1.instances.map((i) => i.key.root)).toEqual([
      { buildIndex: 0, objectId: '10', occurrence: 0 },
      { buildIndex: 0, objectId: '10', occurrence: 0 },
      { buildIndex: 0, objectId: '10', occurrence: 0 },
    ])
    expect(plate1.instances[0]?.platePositionsMm).toEqual([
      10, 22, 0, 10, 25, 0, 7, 22, 0,
    ])
  })

  it('case 4: keeps winding through reflection and nonuniform scale', async () => {
    const side = await ok(files(model(mesh(7, SIDE), item(7))))
    expect(side.instances[0]?.platePositionsMm).toEqual(SIDE)
    expect(cross(side.instances[0]?.platePositionsMm ?? [])).toEqual([0, -9, 0])

    const reflected = await ok(
      files(model(mesh(7, TRIANGLE), item(7, '-1 0 0 0 1 0 0 0 1 10 0 0'))),
    )
    const r = reflected.instances[0]
    expect(r?.worldTransform).toEqual([
      -1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    ])
    expect(r?.platePositionsMm).toEqual([10, 0, 0, 7, 0, 0, 10, 3, 0])
    expect(reflected.geometries[0]?.indices).toEqual([0, 1, 2])
    expect(cross(r?.platePositionsMm ?? [])).toEqual([0, 0, -9])

    // diag(1,1,2): corners give (0,-2,1); the linear map applied to the local
    // normal (0,-1,1) would give (0,-1,2) instead.
    const scaled = await ok(
      files(
        model(
          mesh(7, [0, 0, 0, 1, 0, 0, 0, 1, 1]),
          item(7, '1 0 0 0 1 0 0 0 2 0 0 0'),
        ),
      ),
    )
    expect(scaled.instances[0]?.platePositionsMm).toEqual([
      0, 0, 0, 1, 0, 0, 0, 1, 2,
    ])
    expect(cross(scaled.instances[0]?.platePositionsMm ?? [])).toEqual([
      0, -2, 1,
    ])
  })

  it('case 4: refuses a placement that collapses a triangle, which the bounds reader accepts', async () => {
    const input = files(
      model(mesh(7, SIDE), item(7, '1 0 0 0 1 0 0 0 0 0 0 0')),
    )
    const result = await read(input)
    expect(result).toEqual({
      ok: false,
      code: 'degenerate-geometry',
      reason: 'A geometria contém um triângulo sem área válida.',
    })
    const bytes = buildZip(input)
    const ordinary = await readPlateModel(bufferSource(bytes), { plate: 1 })
    expect(ordinary.ok).toBe(true)
  })

  it('retains duplicate triangles in XML order and excludes non-printable items', async () => {
    const m = await ok(
      files(
        model(
          mesh(7, TRIANGLE, [
            [0, 1, 2],
            [2, 0, 1],
            [0, 1, 2],
          ]),
          item(7, '1 0 0 0 1 0 0 0 1 20 0 0', ' printable="0"') + item(7),
        ),
      ),
    )
    expect(m.geometries[0]?.indices).toEqual([0, 1, 2, 2, 0, 1, 0, 1, 2])
    expect(m.instances.map((i) => i.key.root)).toEqual([
      { buildIndex: 1, objectId: '7', occurrence: 1 },
    ])
    expect(corners(m.instances[0]?.platePositionsMm ?? [])).toEqual(TRIANGLE)
  })

  it('publishes a deeply frozen result', async () => {
    const m = await ok(composedFiles())
    const instance = m.instances[0]
    const geometry = m.geometries[0]
    for (const value of [
      m,
      m.bedMm,
      m.plateOriginMm,
      m.geometries,
      m.instances,
      geometry,
      geometry?.positionsMm,
      geometry?.indices,
      instance,
      instance?.key,
      instance?.key.root,
      instance?.key.component,
      instance?.buildTransform,
      instance?.componentTransform,
      instance?.worldTransform,
      instance?.plateTransform,
      instance?.platePositionsMm,
    ])
      expect(Object.isFrozen(value)).toBe(true)
    expect(() => (geometry?.indices as number[]).push(0)).toThrow(TypeError)
  })

  it('leaves the ordinary bounds-only reader contract unchanged', async () => {
    const result = await readPlateModel(bufferSource(buildZip(directFiles())), {
      plate: 1,
    })
    if (!result.ok) throw new Error(result.code)
    expect(result.model.profile).toBe('plate-model-v1')
    expect(result.model.items).toEqual([
      {
        key: { buildIndex: 0, objectId: '7', occurrence: 0, name: '' },
        printable: true,
        transform: IDENTITY,
        worldBoundsMm: { minX: 0, minY: 0, maxX: 3, maxY: 3 },
        vertexCount: 3,
      },
    ])
    expect(
      await readPlateModel(
        bufferSource(buildZip(directFiles())),
        { plate: 1 },
        {
          limits: { maxTriangles: 1 } as never,
        },
      ),
    ).toMatchObject({ ok: false, code: 'invalid-request' })
  })
})

describe('readLibraryMeshModel: literal refusals', () => {
  it('case 5: preserves strict profile refusals and adds degenerate-geometry', async () => {
    const one = (
      positions: readonly (number | string)[],
      tris?: (number | string)[][],
    ) => files(model(mesh(7, positions, tris), item(7)))
    expect(await refusal(one([0, 0, 0, 1, 0, 0, 2, 0, 0]))).toBe(
      'degenerate-geometry',
    )
    expect(await refusal(one(TRIANGLE, [[0, 0, 1]]))).toBe('unsupported-object')
    expect(await refusal(one(TRIANGLE, [[0, 1, 3]]))).toBe('unsupported-object')
    expect(await refusal(one(['1e309', 0, 0, 3, 0, 0, 0, 3, 0]))).toBe(
      'non-finite-number',
    )
    expect(
      await refusal(files(model(mesh(7, TRIANGLE), item(7), 'inch'))),
    ).toBe('unsupported-unit')
    const noBed = directFiles()
    delete noBed['Metadata/project_settings.config']
    expect(await refusal(noBed)).toBe('missing-bed')
    expect(
      await refusal(
        files(
          model(
            mesh(7, TRIANGLE) +
              components(10, [{ objectId: 7 }]) +
              components(11, [{ objectId: 10 }]),
            item(10),
          ),
        ),
      ),
    ).toBe('unsupported-component')
  })

  it('refuses invalid, unknown and raised limits', async () => {
    for (const limits of [
      { maxTriangles: 100_001 },
      { maxOutputBytes: 16 * 1024 * 1024 + 1 },
      { maxXmlBytes: 0 },
      { maxComponents: 1.5 },
      { maxOccurrences: Number.MAX_SAFE_INTEGER + 1 },
      { maxFaces: 1 },
    ])
      expect(
        await refusal(directFiles(), 1, { limits } as LibraryMeshOptions),
      ).toBe('invalid-request')
  })
})

describe('readLibraryMeshModel: exact budgets', () => {
  const twoTriangles = files(
    model(
      mesh(7, TRIANGLE, [
        [0, 1, 2],
        [0, 1, 2],
      ]),
      item(7),
    ),
  )
  const twoBuilds = files(
    model(mesh(7, TRIANGLE), item(7) + item(7, '1 0 0 0 1 0 0 0 1 20 0 0')),
  )
  const twoRefs = files(
    model(
      mesh(7, TRIANGLE) +
        components(10, [
          { objectId: 7 },
          { objectId: 7, transform: '1 0 0 0 1 0 0 0 1 20 0 0' },
        ]),
      item(10),
    ),
  )
  const unusedMesh = files(
    model(mesh(7, TRIANGLE) + mesh(8, TRIANGLE), item(7)),
  )

  const cases: readonly [
    string,
    Files,
    keyof NonNullable<LibraryMeshOptions['limits']>,
    number,
  ][] = [
    [
      'parsed triangles, even over three vertices',
      twoTriangles,
      'maxTriangles',
      2,
    ],
    [
      'parsed vertices, including unused meshes',
      unusedMesh,
      'maxParsedVertices',
      6,
    ],
    ['expanded triangles across builds', twoBuilds, 'maxExpandedTriangles', 2],
    ['expanded vertices across builds', twoBuilds, 'maxExpandedVertices', 6],
    ['mesh occurrences', twoBuilds, 'maxOccurrences', 2],
    ['component references', twoRefs, 'maxComponents', 2],
    ['existing parsed vertex limit', unusedMesh, 'maxVertices', 6],
  ]
  for (const [what, input, key, exact] of cases) {
    it(`accepts ${what} at ${key}=${exact} and refuses below it`, async () => {
      await ok(input, 1, { limits: { [key]: exact } })
      expect(await refusal(input, 1, { limits: { [key]: exact - 1 } })).toBe(
        'limit-exceeded',
      )
    })
  }

  it('charges cumulative XML and settings bytes of every read part', async () => {
    const input = composedFiles()
    // Every part the strict pass reads; [Content_Types].xml is absent here.
    const total = Object.values(input).reduce(
      (sum, text) => sum + Buffer.byteLength(text),
      0,
    )
    await ok(input, 1, { limits: { maxXmlBytes: total } })
    expect(
      await refusal(input, 1, { limits: { maxXmlBytes: total - 1 } }),
    ).toBe('limit-exceeded')
  })

  it('charges the logical output before allocation (1926 bytes for case 1)', async () => {
    // Record 64 + strings 38 + plate 8 + bed 96 + origin 80 + lists 128 = 414;
    // geometry 64 + keys 17 + positions 136 + indices 88 = 305; instance
    // records 200 + root numbers 16 + strings 17 + component 70 +
    // matrices 768 + plate positions 136 = 1207.
    await ok(directFiles(), 1, { limits: { maxOutputBytes: 1926 } })
    expect(
      await refusal(directFiles(), 1, { limits: { maxOutputBytes: 1925 } }),
    ).toBe('limit-exceeded')
    expect(
      await refusal(directFiles(), 1, { limits: { maxOutputBytes: 1 } }),
    ).toBe('limit-exceeded')
  })
})

describe('readLibraryMeshModel: cancellation', () => {
  it('returns cancelled before any read when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    let reads = 0
    const code = await refusal(
      directFiles(),
      1,
      { signal: controller.signal },
      (source) => ({
        size: source.size,
        read: (offset, length) => {
          reads++
          return source.read(offset, length)
        },
      }),
    )
    expect(code).toBe('cancelled')
    expect(reads).toBe(0)
  })

  it('returns cancelled with no partial result when aborted between reads', async () => {
    const controller = new AbortController()
    let reads = 0
    const code = await refusal(
      composedFiles(),
      1,
      { signal: controller.signal },
      (source) => ({
        size: source.size,
        read: async (offset, length) => {
          const bytes = await source.read(offset, length)
          if (++reads === 2) controller.abort()
          return bytes
        },
      }),
    )
    expect(code).toBe('cancelled')
  })

  it('checkpoints at most every 4096 work items in mesh mode', async () => {
    // 12288 vertices: at least 24576 XML events in one part.
    const positions: number[] = []
    for (let i = 0; i < 12_288; i++)
      positions.push(i % 50, Math.floor(i / 50) % 50, 0)
    const input = files(model(mesh(7, positions, [[0, 1, 50]]), item(7)))
    const bytes = buildZip(input)

    const ordinarySpy = vi.spyOn(globalThis, 'setTimeout')
    expect((await readPlateModel(bufferSource(bytes), { plate: 1 })).ok).toBe(
      true,
    )
    const ordinary = ordinarySpy.mock.calls.length
    vi.restoreAllMocks()

    const meshSpy = vi.spyOn(globalThis, 'setTimeout')
    const result = await readLibraryMeshModel(bufferSource(bytes), { plate: 1 })
    expect(result.ok).toBe(true)
    // XML events alone add floor(24576 / 4096) = 6 yields; vertex expansion,
    // copying and plate transformation add more.
    expect(meshSpy.mock.calls.length - ordinary).toBeGreaterThanOrEqual(6)
  })

  it('leaves every source buffer byte-identical', () => {
    expect(sources.length).toBeGreaterThan(20)
  })
})
