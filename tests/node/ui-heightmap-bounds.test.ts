import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_VIEW,
  drawHeightmap,
  meshColor,
  meshRowsFor,
  meshStats,
  meshSummary,
  meshTable,
  projectMesh,
  SCALE_STOPS,
  type BedMeshData,
  type HeightmapContext,
  type MeshRows,
  type Quad,
} from '../../apps/farm/app/components/printer-detail/heightmap-view.ts'

const bounds: Pick<BedMeshData, 'min' | 'max'> = {
  min: [0, 0],
  max: [200, 200],
}
const size = { width: 480, height: 360 }
const nonfinite = [Number.NaN, Infinity, -Infinity]

function assertDrawable(quads: readonly Quad[]) {
  for (const quad of quads) {
    assert.equal(quad.points.length, 4)
    assert.ok(quad.points.flat().every(Number.isFinite), 'finite coordinates')
    assert.ok(Number.isFinite(quad.depth), 'finite depth')
    assert.match(quad.fill, /^rgb\(\d+, \d+, \d+\)$/)
  }
}

test('an empty or entirely nonfinite mesh is never presented as a mesh', () => {
  const unusable: MeshRows[] = [
    [],
    [[]],
    [[], []],
    [nonfinite.slice(0, 2), nonfinite.slice(1)],
  ]
  for (const rows of unusable) {
    assert.equal(meshStats(rows), undefined)
    assert.equal(meshTable(rows, bounds), undefined)
    assert.deepEqual(projectMesh(rows, bounds, DEFAULT_VIEW, size), [])
    assert.equal(
      meshSummary(rows, 'interpolated', 'default'),
      'Sem malha de mesa disponível.',
    )
  }
  const mesh = { profile: null, ...bounds, rows: [], probed: [] }
  assert.deepEqual(meshRowsFor(mesh, 'probed'), [])
})

test('a single row or column has no surface to project', () => {
  for (const rows of [[[0.1, 0.2, 0.3]], [[0.1], [0.2], [0.3]], [[0.1]]]) {
    assert.deepEqual(projectMesh(rows, bounds, DEFAULT_VIEW, size), [])
    assert.equal(meshTable(rows, bounds)?.rows.length, rows.length)
  }
})

test('only cells with four reported corners are projected', () => {
  for (const hole of nonfinite) {
    const quads = projectMesh(
      [
        [0, 0.1, 0.2],
        [0, 0.1, 0.2],
        [0, 0.1, hole],
      ],
      bounds,
      DEFAULT_VIEW,
      size,
    )
    assert.equal(quads.length, 3)
    assertDrawable(quads)
  }
  const ragged = projectMesh(
    [[0, 0.1, 0.2], [0, 0.1], [], [0, 0.1, 0.2]],
    bounds,
    DEFAULT_VIEW,
    size,
  )
  assert.equal(ragged.length, 1)
  assertDrawable(ragged)
})

test('a ragged table stays rectangular and marks missing points', () => {
  const sparse = [0.4]
  sparse[2] = 0.6
  const table = meshTable([[0.1, 0.2, 0.3], [0.5], [], sparse], bounds)!
  assert.equal(table.columns.length, 3)
  assert.deepEqual(
    table.rows.map(({ cells }) => cells.map(({ text }) => text)),
    [
      ['0,100', '0,200', '0,300'],
      ['0,500', '—', '—'],
      ['—', '—', '—'],
      ['0,400', '—', '0,600'],
    ],
  )
  for (const cell of table.rows.flatMap(({ cells }) => cells))
    if (cell.text === '—') {
      assert.ok(Number.isNaN(cell.value))
      assert.equal(cell.fill, 'transparent')
    } else assert.match(cell.fill, /^rgb\(/)
})

test('a nonfinite point gets no height colour in the table', () => {
  for (const hole of nonfinite) {
    const cell = meshTable([[0, hole, 1]], bounds)!.rows[0]!.cells[1]!
    assert.equal(cell.text, '—')
    assert.equal(cell.fill, 'transparent')
  }
  // The exported colour scale itself keeps its middle colour fallback.
  assert.equal(meshColor(Number.NaN, 0, 1), SCALE_STOPS[2])
})

test('a mesh larger than the argument stack still has correct statistics', () => {
  const wide = Array.from({ length: 200_000 }, (_, index) => index % 7)
  assert.deepEqual(meshStats([wide, [-1, 9]]), {
    min: -1,
    max: 9,
    range: 10,
    columns: 200_000,
    rows: 2,
  })
  const tall = Array.from({ length: 200_000 }, () => [0.5])
  assert.deepEqual(meshStats(tall), {
    min: 0.5,
    max: 0.5,
    range: 0,
    columns: 1,
    rows: 200_000,
  })
})

test('the largest mesh the protocol carries draws every cell', () => {
  const rows = Array.from({ length: 64 }, (_, row) =>
    Array.from({ length: 64 }, (_, column) => (row + column) / 1000),
  )
  const quads = projectMesh(rows, bounds, DEFAULT_VIEW, size)
  assert.equal(quads.length, 63 * 63)
  assertDrawable(quads)
})

test('heights whose range overflows are not presented as a mesh', () => {
  const rows = [
    [-1e308, 0],
    [0, 1e308],
  ]
  assert.equal(meshStats(rows), undefined)
  assert.equal(meshTable(rows, bounds), undefined)
  assert.deepEqual(projectMesh(rows, bounds, DEFAULT_VIEW, size), [])
  assert.equal(
    meshSummary(rows, 'probed', null),
    'Sem malha de mesa disponível.',
  )
})

test('huge heights with a finite range keep finite coordinates', () => {
  for (const sign of [1, -1]) {
    const quads = projectMesh(
      [
        [1e308 * sign, 1.2e308 * sign],
        [1.4e308 * sign, 1.5e308 * sign],
      ],
      bounds,
      DEFAULT_VIEW,
      size,
    )
    assert.equal(quads.length, 1)
    assertDrawable(quads)
  }
})

test('unusable bed bounds keep coordinates finite and are not labelled', () => {
  const rows = [
    [0, 0.1],
    [0.2, 0.3],
  ]
  const unusable: Pick<BedMeshData, 'min' | 'max'>[] = [
    ...nonfinite.map((value) => ({
      min: [value, value] as const,
      max: [200, 200] as const,
    })),
    { min: [0, 0], max: [Infinity, 200] },
    { min: [-1e308, -1e308], max: [1e308, 1e308] },
  ]
  for (const bad of unusable) {
    const quads = projectMesh(rows, bad, DEFAULT_VIEW, size)
    assert.equal(quads.length, 1)
    assertDrawable(quads)
    const table = meshTable(rows, bad)!
    for (const label of [
      ...table.columns,
      ...table.rows.map((row) => row.label),
    ])
      assert.doesNotMatch(label, /NaN|∞|Infinity/)
  }
  const table = meshTable(rows, { min: [Number.NaN, 5], max: [200, 25] })!
  assert.deepEqual(table.columns, ['—', '—'])
  assert.deepEqual(
    table.rows.map(({ label }) => label),
    ['5,0', '25,0'],
  )
})

test('zero-size bounds still give finite coordinates', () => {
  const quads = projectMesh(
    [
      [0, 0.1],
      [0.2, 0.3],
    ],
    { min: [10, 10], max: [10, 10] },
    DEFAULT_VIEW,
    size,
  )
  assert.equal(quads.length, 1)
  assertDrawable(quads)
})

test('drawing no quads only clears the canvas', () => {
  const calls: string[] = []
  const record = (name: string) => () => void calls.push(name)
  const context = {
    clearRect: record('clearRect'),
    beginPath: record('beginPath'),
    moveTo: record('moveTo'),
    lineTo: record('lineTo'),
    closePath: record('closePath'),
    fill: record('fill'),
    stroke: record('stroke'),
  } as unknown as HeightmapContext
  assert.equal(drawHeightmap(context, [], size), 0)
  assert.deepEqual(calls, ['clearRect'])
})
