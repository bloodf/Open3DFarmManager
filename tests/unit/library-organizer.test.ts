// Organizer preview facade: real stored-ZIP 3MF originals go through the real
// verified-source constructor, the real strict reader and the real placement
// stage. Fixtures are original hand-written XML/JSON built in-test (3MF core
// 2015/02 with the production extension 2015/06); they are not slicer or
// hardware round trips. Expected geometry, transform text and canonical plan
// text are literal values worked out by hand from the grid and transform rules
// in docs/roadmap/organizer-application-design.md; the digest is checked
// against Node SHA-256 of that literal text, never through production helpers.

import { createHash } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type FsPromises = typeof import('node:fs/promises')
type SourceModule =
  typeof import('../../apps/farm/server/utils/library/organizer-source.ts')

// Passthrough fs mock: real files, with every opened handle recorded and an
// optional per-test wrapper.
const hooks = vi.hoisted(() => ({
  handles: [] as FileHandle[],
  wrap: null as null | ((handle: FileHandle, flags: string) => void),
  rangeLengths: [] as number[],
  onRange: null as null | ((call: number) => void),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<FsPromises>()
  return {
    ...actual,
    open: (async (...args: Parameters<FsPromises['open']>) => {
      const handle = await actual.open(...args)
      hooks.handles.push(handle)
      hooks.wrap?.(handle, String(args[1] ?? 'r'))
      return handle
    }) as FsPromises['open'],
  }
})

// Passthrough spy on the real registry-backed range reader; the registry and
// every other export stay the actual module's.
vi.mock(
  '../../apps/farm/server/utils/library/organizer-source.ts',
  async (importOriginal) => {
    const actual = await importOriginal<SourceModule>()
    return {
      ...actual,
      readVerifiedRange: (
        ...args: Parameters<SourceModule['readVerifiedRange']>
      ) => {
        hooks.rangeLengths.push(args[2])
        hooks.onRange?.(hooks.rangeLengths.length)
        return actual.readVerifiedRange(...args)
      },
    }
  },
)

const fs = await vi.importActual<FsPromises>('node:fs/promises')
const {
  ORGANIZER_SOURCE_MAX_READ_BYTES,
  disposeVerifiedSource,
  openVerifiedLibrarySource,
} = await import('../../apps/farm/server/utils/library/organizer-source.ts')
const { canonicalPlanJson, planArrangement } =
  await import('../../apps/farm/server/utils/library/organizer.ts')
type VerifiedSource =
  import('../../apps/farm/server/utils/library/organizer-source.ts').VerifiedSource
type ArrangeChoices =
  import('../../packages/shared/src/print-file/3mf-arrange.ts').ArrangeChoices
type ArrangePlanResult =
  import('../../packages/shared/src/print-file/3mf-arrange.ts').ArrangePlanResult

// ------------------------------------------------------------ fixtures

type Files = Record<string, string>

/** Stored (method 0) ZIP: byte-deterministic, no zlib dependence. */
function storedZip(files: Files): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8')
    const name = Buffer.from(path, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(data.length, 20)
    header.writeUInt32LE(data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(offset, 42)
    central.push(header, name)
    parts.push(local, name, data)
    offset += 30 + name.length + data.length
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

/** Box 30 × 10 × 4 mm: eight corners, two triangles. */
const BOX = `<object id="1" p:UUID="00000000-0000-4000-8000-000000000001" type="model"><mesh><vertices>${[
  [0, 0, 0],
  [30, 0, 0],
  [30, 10, 0],
  [0, 10, 0],
  [0, 0, 4],
  [30, 0, 4],
  [30, 10, 4],
  [0, 10, 4],
]
  .map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`)
  .join(
    '',
  )}</vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="4" v2="5" v3="6"/></triangles></mesh></object>`

function original(
  options: { transform?: string; unit?: string; padding?: number } = {},
): Buffer {
  const transform = options.transform ?? '1 0 0 0 1 0 0 0 1 100 100 0'
  const unit = options.unit ?? 'millimeter'
  // Insignificant whitespace grows the stored model entry past one range.
  const pad = ' '.repeat(options.padding ?? 0)
  return storedZip({
    '_rels/.rels': `${DECL}<Relationships xmlns="${RELS}"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="${MODEL_REL}"/></Relationships>`,
    '3D/3dmodel.model': `${DECL}<model unit="${unit}" xml:lang="en-US" xmlns="${CORE}" xmlns:p="${PROD}" requiredextensions="p"><resources>${BOX}${pad}</resources><build p:UUID="00000000-0000-4000-8000-000000000900"><item objectid="1" p:UUID="00000000-0000-4000-8000-000000001000" transform="${transform}"/></build></model>`,
    'Metadata/project_settings.config': JSON.stringify({
      printable_area: ['0x0', '200x0', '200x180', '0x180'],
      bed_exclude_area: ['0x0', '20x0', '20x15', '0x15'],
      print_sequence: 'by layer',
      enable_prime_tower: '0',
    }),
  })
}

const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

// ------------------------------------------------------------ harness

let originalTmp: string | undefined
let root = ''
const opened: VerifiedSource[] = []

beforeEach(async () => {
  hooks.handles.length = 0
  hooks.wrap = null
  hooks.rangeLengths.length = 0
  hooks.onRange = null
  root = await fs.mkdtemp(join(tmpdir(), 'organizer-plan-test-'))
  originalTmp = process.env.TMPDIR
  // os.tmpdir() reads TMPDIR on each call, so snapshots land in this test dir.
  process.env.TMPDIR = root
})

afterEach(async () => {
  for (const source of opened.splice(0)) await disposeVerifiedSource(source)
  process.env.TMPDIR = originalTmp
  if (originalTmp === undefined) delete process.env.TMPDIR
  // Every task-owned snapshot is disposed: no handle or pathname remains.
  expect(hooks.handles.every((h) => h.fd === -1)).toBe(true)
  const left = await fs.readdir(root)
  // Remove only the known task-owned layout; never a broad recursive delete.
  for (const name of left) {
    await fs.unlink(join(root, name, 'snapshot')).catch(() => {})
    await fs.rmdir(join(root, name)).catch(() => {})
  }
  await fs.rmdir(root)
  expect(left).toEqual([])
})

/** Verifies bytes through the real constructor with a synthetic store stream. */
async function verify(bytes: Uint8Array): Promise<VerifiedSource> {
  const chunks: Uint8Array[] = []
  for (let i = 0; i < bytes.byteLength; i += 64 * 1024)
    chunks.push(Buffer.from(bytes.subarray(i, i + 64 * 1024)))
  const digest = sha(bytes)
  const result = await openVerifiedLibrarySource(
    {
      read: async () => ({
        size: bytes.byteLength,
        range: null,
        stream: Readable.from(chunks, { objectMode: true }) as never,
      }),
    },
    {
      id: 'version-1',
      sha256: digest,
      sizeBytes: bytes.byteLength,
      storageLocation: 'server',
      kind: '3mf',
      deletedAt: null,
      purgedAt: null,
    },
    digest,
  )
  if (!result.ok) throw new Error(`verification refused: ${result.code}`)
  opened.push(result.source)
  return result.source
}

const CHOICES: ArrangeChoices = { plate: 1, spacingMm: 6, quarterTurns: true }

function proposal(result: ArrangePlanResult) {
  if (!result.ok) throw new Error(`refused: ${result.code}`)
  return result.proposal
}

function refused(result: ArrangePlanResult) {
  expect(result.ok).toBe(false)
  expect(Object.keys(result).sort()).toEqual(['code', 'ok', 'reason'])
  if (result.ok) throw new Error('expected a refusal')
  expect(result.reason).toMatch(/\S/)
  return result.code
}

// Literal fixture identity: SHA-256 of the stored-ZIP bytes built above.
const FIXTURE_SHA =
  'afa5e800e37f0b6480ecbb6201a917093e72caa1b32adb6446a7aeac1235a7b1'

// Hand-derived plan: grid r = 1, pad = 6, blocked cells x 0..20, y 0..15.
// Turn 0 kernel 42 × 22 first fits at spot (21, 0); after bounds start at
// (21 + 6, 0 + 6) = (27, 6). Pivot (115, 105), shift (−73, −94): the
// translation (100, 100) becomes (27, 6) with no rotation.
const CANONICAL = `{"algorithm":"bbox-quarter-v1","bedMm":{"maxX":200,"maxY":180,"minX":0,"minY":0},"blockedMm":[{"maxX":20,"maxY":15,"minX":0,"minY":0}],"choices":{"plate":1,"quarterTurns":true,"spacingMm":6},"effectiveSpacingMm":6,"gridResolutionMm":1,"items":[{"buildIndex":0,"quarterTurns":0,"transformText":"1 0 0 0 1 0 0 0 1 27 6 0"}],"plate":1,"plateCount":1,"plateOriginMm":[0,0],"profile":"organizer-apply-v1","sourceSha256":"${FIXTURE_SHA}","spacingSource":"requested"}`
const PLAN_DIGEST =
  '58b36c886f3bac52cb06b8d75484913551e454e159786ec5d13d88ceaf2233bf'

// ------------------------------------------------------------ tests

describe('planArrangement: verified preview', () => {
  test('literal geometry and canonical digest for the hand-built original', async () => {
    const bytes = original()
    expect(sha(bytes)).toBe(FIXTURE_SHA)
    expect(
      createHash('sha256')
        .update(`o3dfm-organizer-plan/v1\n${CANONICAL}`, 'utf8')
        .digest('hex'),
    ).toBe(PLAN_DIGEST)

    const result = await planArrangement(await verify(bytes), CHOICES)
    expect(result).toEqual({
      ok: true,
      proposal: {
        planDigest: PLAN_DIGEST,
        plate: 1,
        plateCount: 1,
        bedMm: { minX: 0, minY: 0, maxX: 200, maxY: 180 },
        effectiveSpacingMm: 6,
        items: [
          {
            key: { buildIndex: 0, objectId: '1', occurrence: 0, name: '' },
            quarterTurns: 0,
            beforeMm: { minX: 100, minY: 100, maxX: 130, maxY: 110 },
            afterMm: { minX: 27, minY: 6, maxX: 57, maxY: 16 },
          },
        ],
      },
    })
    expect(Object.isFrozen(proposal(result))).toBe(true)
  })

  test('equal bytes through distinct tokens yield equal proposals', async () => {
    const a = await verify(original())
    const b = await verify(original())
    expect(a).not.toBe(b)
    expect(await planArrangement(b, CHOICES)).toEqual(
      await planArrangement(a, CHOICES),
    )
  })

  test('every choice and the source bytes bind the digest', async () => {
    const source = await verify(original())
    const base = proposal(await planArrangement(source, CHOICES)).planDigest
    const fewerTurns = proposal(
      await planArrangement(source, { ...CHOICES, quarterTurns: false }),
    )
    // Same geometry, different reviewed choices.
    expect(fewerTurns.items[0]?.afterMm).toEqual({
      minX: 27,
      minY: 6,
      maxX: 57,
      maxY: 16,
    })
    const spacing = proposal(
      await planArrangement(source, { ...CHOICES, spacingMm: 5 }),
    )
    expect(spacing.items[0]?.afterMm).toEqual({
      minX: 26,
      minY: 5,
      maxX: 56,
      maxY: 15,
    })
    const other = proposal(
      await planArrangement(
        await verify(original({ transform: '1 0 0 0 1 0 0 0 1 100 120 0' })),
        CHOICES,
      ),
    )
    expect(other.items[0]?.afterMm).toEqual(
      proposal(await planArrangement(source, CHOICES)).items[0]?.afterMm,
    )
    const digests = [
      base,
      fewerTurns.planDigest,
      spacing.planDigest,
      other.planDigest,
    ]
    expect(new Set(digests).size).toBe(4)
    for (const d of digests) expect(d).toMatch(/^[0-9a-f]{64}$/)
  })

  test('negative zero spacing normalizes to zero', async () => {
    const source = await verify(original())
    const zero = proposal(
      await planArrangement(source, { ...CHOICES, spacingMm: 0 }),
    )
    const negative = proposal(
      await planArrangement(source, { ...CHOICES, spacingMm: -0 }),
    )
    expect(negative).toEqual(zero)
    expect(Object.is(negative.effectiveSpacingMm, 0)).toBe(true)
  })

  test('serialized proposal carries only domain summaries', async () => {
    const source = await verify(original())
    const result = proposal(await planArrangement(source, CHOICES))
    const text = JSON.stringify(result)
    expect(Object.keys(result).sort()).toEqual([
      'bedMm',
      'effectiveSpacingMm',
      'items',
      'planDigest',
      'plate',
      'plateCount',
    ])
    expect(Object.keys(result.items[0] ?? {}).sort()).toEqual([
      'afterMm',
      'beforeMm',
      'key',
      'quarterTurns',
    ])
    for (const forbidden of [
      'transform',
      '1 0 0 0 1',
      'span',
      'edit',
      FIXTURE_SHA,
      root,
      'snapshot',
      'version-1',
      'organizer-apply-v1',
    ])
      expect(text).not.toContain(forbidden)
  })

  test('services a model entry larger than one source range in bounded chunks', async () => {
    const bytes = original({ padding: ORGANIZER_SOURCE_MAX_READ_BYTES + 4096 })
    const result = proposal(await planArrangement(await verify(bytes), CHOICES))
    expect(result.items[0]?.afterMm).toEqual({
      minX: 27,
      minY: 6,
      maxX: 57,
      maxY: 16,
    })
    expect(Math.max(...hooks.rangeLengths)).toBe(
      ORGANIZER_SOURCE_MAX_READ_BYTES,
    )
    expect(
      hooks.rangeLengths.filter((n) => n === ORGANIZER_SOURCE_MAX_READ_BYTES),
    ).toHaveLength(1)
  })
})

describe('planArrangement: refusals without partial proposals', () => {
  test('a fabricated token refuses through the registry', async () => {
    const fake = Object.freeze(Object.create(null)) as VerifiedSource
    expect(refused(await planArrangement(fake, CHOICES))).toBe(
      'unsupported-for-apply',
    )
    expect(refused(await planArrangement({} as VerifiedSource, CHOICES))).toBe(
      'unsupported-for-apply',
    )
    expect(hooks.rangeLengths).toEqual([])
  })

  test('a disposed token refuses without reading', async () => {
    const source = await verify(original())
    await disposeVerifiedSource(source)
    expect(refused(await planArrangement(source, CHOICES))).toBe('cancelled')
    expect(hooks.rangeLengths).toEqual([])
  })

  test('a snapshot that changes after verification refuses source-changed', async () => {
    let tamper = false
    hooks.wrap = (handle, flags) => {
      if (flags !== 'r') return
      const stat = handle.stat.bind(handle) as () => Promise<{ size: number }>
      handle.stat = (async () => {
        const real = await stat()
        return tamper ? { ...real, size: real.size + 1 } : real
      }) as unknown as FileHandle['stat']
    }
    const source = await verify(original())
    tamper = true
    expect(refused(await planArrangement(source, CHOICES))).toBe(
      'source-changed',
    )
    // The registry now holds the token invalid.
    tamper = false
    expect(refused(await planArrangement(source, CHOICES))).toBe(
      'source-changed',
    )
  })

  test('an abort during composition refuses cancelled', async () => {
    const source = await verify(original())
    const controller = new AbortController()
    hooks.onRange = (call) => {
      if (call === 2) controller.abort()
    }
    expect(
      refused(await planArrangement(source, CHOICES, controller.signal)),
    ).toBe('cancelled')
    expect(
      refused(await planArrangement(source, CHOICES, AbortSignal.abort())),
    ).toBe('cancelled')
  })

  test('malformed, unsupported and unplaceable originals refuse with domain codes', async () => {
    const notZip = Buffer.from('this is not a zip archive at all', 'utf8')
    expect(refused(await planArrangement(await verify(notZip), CHOICES))).toBe(
      'unreadable-archive',
    )
    expect(
      refused(
        await planArrangement(
          await verify(original({ unit: 'inch' })),
          CHOICES,
        ),
      ),
    ).toBe('unsupported-unit')
    const source = await verify(original())
    expect(
      refused(await planArrangement(source, { ...CHOICES, plate: 2 })),
    ).toBe('plate-not-found')
    // A 190 mm part with 20 mm spacing leaves no room in either orientation.
    const wide = await verify(
      original({ transform: '6.3333333333333 0 0 0 1 0 0 0 1 5 100 0' }),
    )
    expect(
      refused(await planArrangement(wide, { ...CHOICES, spacingMm: 20 })),
    ).toBe('does-not-fit')
  })

  test('invalid choices refuse before any read', async () => {
    const source = await verify(original())
    for (const bad of [
      { ...CHOICES, spacingMm: Number.NaN },
      { ...CHOICES, spacingMm: Number.POSITIVE_INFINITY },
      { ...CHOICES, spacingMm: 20.5 },
      { ...CHOICES, plate: 0 },
      { ...CHOICES, plate: 1.5 },
      { ...CHOICES, quarterTurns: 'yes' },
      { ...CHOICES, transformText: '1 0 0 0 1 0 0 0 1 0 0 0' },
      { plate: 1, spacingMm: 6 },
    ])
      expect(
        refused(
          await planArrangement(source, bad as unknown as ArrangeChoices),
        ),
      ).toBe('invalid-choices')
    expect(hooks.rangeLengths).toEqual([])
  })
})

describe('canonicalPlanJson', () => {
  const plan = () => ({
    sourceSha256: 'a'.repeat(64),
    profile: 'organizer-apply-v1',
    algorithm: 'bbox-quarter-v1',
    plate: 1,
    plateCount: 1,
    choices: { plate: 1, spacingMm: 0.5, quarterTurns: false },
    bedMm: { minX: 0, minY: 0, maxX: 200, maxY: 180 },
    plateOriginMm: [-0, 0],
    gridResolutionMm: 1,
    effectiveSpacingMm: 0.5,
    spacingSource: 'requested',
    blockedMm: [],
    items: [{ buildIndex: 0, quarterTurns: 1, transformText: 'x' }],
  })
  const TEXT = `{"algorithm":"bbox-quarter-v1","bedMm":{"maxX":200,"maxY":180,"minX":0,"minY":0},"blockedMm":[],"choices":{"plate":1,"quarterTurns":false,"spacingMm":0.5},"effectiveSpacingMm":0.5,"gridResolutionMm":1,"items":[{"buildIndex":0,"quarterTurns":1,"transformText":"x"}],"plate":1,"plateCount":1,"plateOriginMm":[0,0],"profile":"organizer-apply-v1","sourceSha256":"${'a'.repeat(64)}","spacingSource":"requested"}`

  test('sorts keys, preserves arrays and normalizes negative zero', () => {
    expect(canonicalPlanJson(plan())).toBe(TEXT)
    const reordered = Object.fromEntries(Object.entries(plan()).reverse())
    expect(canonicalPlanJson(reordered)).toBe(TEXT)
  })

  test('rejects nonfinite, undefined, sparse and unexpected data', () => {
    const cases: unknown[] = [
      { ...plan(), effectiveSpacingMm: Number.NaN },
      { ...plan(), gridResolutionMm: Number.POSITIVE_INFINITY },
      { ...plan(), spacingSource: undefined },
      { ...plan(), extra: 1 },
      (({ profile: _p, ...rest }) => rest)(plan()),
      // eslint-disable-next-line no-sparse-arrays
      { ...plan(), plateOriginMm: [0, , 0] },
      { ...plan(), plate: 1.5 },
      { ...plan(), choices: new Map() },
    ]
    for (const value of cases)
      expect(() => canonicalPlanJson(value)).toThrow(/non-canonical/)
  })
})
