import { describe, expect, it } from 'vitest'
import {
  resolveSessionRequest,
  sessionFloat,
} from '../../../packages/shared/src/orca-embedder/embedder-session-request'

const modifier = Object.freeze({
  subtype: 'modifier_part',
  positions: [],
  indices: [],
})
const mesh = Object.freeze({
  subtype: 'normal_part',
  positions: Object.freeze([0, 0, 0, 6, 0, 0, 0, 6, 0]),
  indices: Object.freeze([0, 1, 2, 0, 0, 0]),
})
const entry = Object.freeze({
  id: 31,
  name: 'Plate',
  hasCutConnectors: false,
  plain: false,
  parts: Object.freeze([modifier, mesh]),
})
const job = Object.freeze({
  id: 'current',
  applied: false,
  hasModelSettings: true,
  entries: Object.freeze([{ ...entry, id: 30, plain: true }, entry]),
})
const settings = Object.freeze({
  cover_nfc: 0.7,
  cover_magnet: 1.4,
  user_presets: Object.freeze([
    Object.freeze({
      id: 'user-tag',
      name: '  Rectangular   tag ',
      kind: 'nfc',
      shape: 'block',
      l: 12,
      w: 8,
      t: 2,
    }),
    Object.freeze({
      id: 'user-invalid',
      name: '',
      kind: 'magnet',
      shape: 'disc',
    }),
    // The source limits: a name of at most 40 characters and dimensions of at most 300 mm.
    Object.freeze({
      id: 'user-limit',
      name: 'L'.repeat(40),
      kind: 'nfc',
      shape: 'disc',
      d: 300,
      t: 300,
    }),
    Object.freeze({
      id: 'user-over',
      name: 'L'.repeat(41),
      kind: 'nfc',
      shape: 'disc',
      d: 300,
      t: 300,
    }),
  ]),
})
const form = Object.freeze({
  job: 'current',
  object: 1,
  part: 1,
  tri: 0,
  point: Object.freeze([1, 1, 0]),
  preset: 'magnet-disc-5x2',
  mode: 'embedded',
})
const resolve = (patch: Record<string, unknown> = {}) =>
  resolveSessionRequest(job, settings, { ...form, ...patch })

describe('embedded session request', () => {
  it('returns the selected entry and the source request with default spin and magnet cover', () => {
    expect(resolveSessionRequest(job, settings, form)).toEqual({
      ok: true,
      entry,
      part: 1,
      request: {
        insert: {
          id: 'magnet-disc-5x2',
          label: '5x2 magnet',
          kind: 'magnet',
          shape: 'disc',
          l: 5,
          w: 5,
          t: 2,
          d: 5,
          builtin: true,
        },
        mode: 'embedded',
        point: [1, 1, 0],
        normal: [0, 0, 1],
        spin: 0,
        cover: 1.4,
        shape: null,
        polarity: null,
      },
    })
  })

  it('resolves custom data first, recentres the face and forwards mode and shape', () => {
    expect(
      resolve({
        custom: Object.freeze({ kind: 'magnet', shape: 'disc', d: 300, t: 1 }),
        center: true,
        cover: 10,
        spin: -900,
        polarity: 'S',
        mode: 'later',
        pocket_shape: 'later-shape',
      }),
    ).toMatchObject({
      ok: true,
      request: {
        point: [2, 2, 0],
        mode: 'later',
        shape: 'later-shape',
        cover: 10,
        spin: -900,
        polarity: 'S',
        insert: {
          id: 'custom',
          label: '300x1 magnet',
          l: 300,
          w: 300,
          t: 1,
          builtin: false,
        },
      },
    })
  })

  it('uses the stored NFC preset and accepts points anywhere on the tolerated plane', () => {
    expect(
      resolve({
        preset: 'user-tag',
        point: [100, 100, 1],
        mode: undefined,
        cover: null,
      }),
    ).toMatchObject({
      ok: true,
      request: {
        mode: null,
        cover: 0.7,
        point: [100, 100, 1],
        insert: {
          id: 'user-tag',
          label: 'Rectangular tag',
          kind: 'nfc',
          shape: 'block',
          l: 12,
          w: 8,
          t: 2,
        },
      },
    })
    expect(resolve({ cover: 0 })).toMatchObject({
      ok: true,
      request: { cover: 0 },
    })
  })

  it('keeps the source limits: a 40 character name and 300 mm dimensions', () => {
    expect(resolve({ preset: 'user-limit' })).toMatchObject({
      ok: true,
      request: {
        insert: {
          id: 'user-limit',
          label: 'L'.repeat(40),
          kind: 'nfc',
          shape: 'disc',
          l: 300,
          w: 300,
          t: 300,
          d: 300,
          builtin: false,
        },
        cover: 0.7,
      },
    })
    expect(resolve({ preset: 'user-over' })).toEqual({
      ok: false,
      code: 'bad_name',
      detail: 'the name must have 1 to 40 characters',
    })
  })

  it('labels custom dimensions at the limit and carries d on a built-in block', () => {
    expect(
      resolve({ custom: { kind: 'magnet', shape: 'disc', d: 300, t: 1 } }),
    ).toMatchObject({
      ok: true,
      request: {
        insert: { id: 'custom', label: '300x1 magnet', l: 300, d: 300 },
      },
    })
    expect(resolve({ preset: 'magnet-block-10x5x2' })).toMatchObject({
      ok: true,
      request: {
        insert: {
          id: 'magnet-block-10x5x2',
          label: '10x5x2 magnet',
          kind: 'magnet',
          shape: 'block',
          l: 10,
          w: 5,
          t: 2,
          d: 10,
          builtin: true,
        },
      },
    })
  })

  it('names no preset when the settings user presets are not a list', () => {
    const args = { ...form, preset: 'user-tag' }
    expect(
      resolveSessionRequest(job, { ...settings, user_presets: null }, args),
    ).toEqual({ ok: false, code: 'unknown_preset', detail: 'user-tag' })
    // The snapshot type is narrower than the JSON a settings reader hands over.
    const notAList = 'user-tag' as unknown as readonly unknown[]
    expect(
      resolveSessionRequest(job, { ...settings, user_presets: notAList }, args),
    ).toEqual({ ok: false, code: 'unknown_preset', detail: 'user-tag' })
  })

  it('reads the snapshots without writing to them', () => {
    const custom = Object.freeze({
      kind: 'nfc',
      shape: 'block',
      l: 1,
      w: 2,
      t: 3,
    })
    const point = Object.freeze([1, 1, 0])
    const args = Object.freeze({ ...form, custom, point, center: true })
    expect(resolveSessionRequest(job, settings, args)).toMatchObject({
      ok: true,
      request: { point: [2, 2, 0], insert: { id: 'custom', kind: 'nfc' } },
    })
  })

  it('requires the matching unapplied job before resolving the object', () => {
    for (const result of [
      resolve({ job: undefined, object: false }),
      resolve({ job: 'previous' }),
      resolveSessionRequest(null, settings, form),
      resolveSessionRequest({ ...job, applied: true }, settings, form),
    ]) {
      expect(result).toEqual({
        ok: false,
        code: 'stale_job',
        detail:
          'the project was loaded again or already applied; load it once more',
      })
    }
    expect(resolveSessionRequest(job, settings, [])).toEqual({
      ok: false,
      code: 'bad_request',
      detail: 'a pocket is an object',
    })
  })

  it('checks cut connectors, model settings and plain objects before part selection', () => {
    const cut = {
      ...job,
      hasModelSettings: false,
      entries: [{ ...entry, hasCutConnectors: true, plain: true }],
    }
    const args = { ...form, object: 0, part: -1 }
    expect(resolveSessionRequest(cut, settings, args)).toEqual({
      ok: false,
      code: 'cut_object',
      detail: 'Plate',
    })
    expect(
      resolveSessionRequest(
        { ...job, hasModelSettings: false },
        settings,
        args,
      ),
    ).toEqual({
      ok: false,
      code: 'no_model_settings',
      detail: 'the project has no model_settings.config',
    })
    expect(resolve(args)).toEqual({
      ok: false,
      code: 'unsupported_object',
      detail: 'Plate',
    })
  })

  it.each([
    [{ object: true, part: -1 }, 'bad_request', 'object is out of range'],
    [{ object: '1' }, 'bad_request', 'object is out of range'],
    [{ object: 1.5 }, 'bad_request', 'object is out of range'],
    [{ part: 2 }, 'bad_request', 'part is out of range'],
    [{ part: 0, tri: 100 }, 'bad_part', 'pockets go on model parts only'],
    [{ tri: 0.5 }, 'bad_request', 'tri is out of range'],
    [{ tri: 2 }, 'bad_request', 'tri is out of range'],
    [{ tri: -1 }, 'bad_request', 'tri is out of range'],
    [{ tri: 1, point: null }, 'bad_triangle', 'the face has no area'],
    [{ point: [] }, 'bad_request', 'point is [x, y, z]'],
    [{ point: [0, '1', 0] }, 'bad_request', 'v must be a number'],
    [{ point: [0, true, 0] }, 'bad_request', 'v must be a number'],
    [{ point: [0, 0, Infinity] }, 'bad_request', 'v must be a number'],
    [
      { point: [0, 0, 1.001], center: null },
      'bad_point',
      'the point is not on the face',
    ],
    [{ center: null, preset: null }, 'bad_request', 'center is true or false'],
    [
      { preset: null, cover: -1 },
      'no_preset',
      'name a preset or give custom dimensions',
    ],
    [{ preset: 5 }, 'no_preset', 'name a preset or give custom dimensions'],
    [{ custom: [], preset: 'absent' }, 'unknown_preset', 'absent'],
    [
      { preset: 'user-invalid' },
      'bad_name',
      'the name must have 1 to 40 characters',
    ],
    [
      { custom: { kind: 'magnet', shape: 'disc', d: 301, t: 1 } },
      'bad_dimension',
      'd must be between 0 and 300 mm',
    ],
    [
      { custom: { kind: 'magnet', shape: 'block', l: 0, w: 2, t: 1 } },
      'bad_dimension',
      'l must be between 0 and 300 mm',
    ],
    [{ cover: 10.001, spin: null }, 'bad_request', 'cover must be a number'],
    [{ spin: null, polarity: 'X' }, 'bad_request', 'spin must be a number'],
    [
      { preset: 'user-tag', polarity: 'N' },
      'bad_request',
      'polarity is N or S for magnets',
    ],
  ])('returns the first refusal for %j', (patch, code, detail) => {
    expect(resolve(patch)).toEqual({ ok: false, code, detail })
  })

  it.each([
    ['  +١_٢.٥e-1 ', 1.25],
    [true, 1],
    [false, 0],
    [2.5, 2.5],
    ['', null],
    ['0x10', null],
    ['1__0', null],
    ['1e999', null],
    [Infinity, null],
    [[], null],
    [null, null],
    ['1_000', 1000],
    ['1.', 1],
    ['.5', 0.5],
    ['+.5e1', 5],
    ['1e1_0', 1e10],
    ['1.5\n', 1.5],
    ['\u0661\u0662.\u0665', 12.5],
    ['\uff11\uff12', 12],
    ['\u00a01.5', 1.5],
    ['\u20281.5', 1.5],
    ['\x1c1.5', null],
    ['\u180e1.5', null],
    ['\ufeff1.5', null],
    ['1 2', null],
    ['1_', null],
    ['_1', null],
    ['1_.5', null],
    ['1e_5', null],
    ['inf', null],
    ['nan', null],
  ])('coerces settings floats like the source for %j', (raw, expected) => {
    expect(sessionFloat(raw)).toBe(expected)
  })

  it('coerces integers past the double range like the source', () => {
    expect(sessionFloat(10n)).toBe(10)
    expect(sessionFloat(2n ** 60n)).toBe(1152921504606846976)
    // `float(2 ** 1024)` raises OverflowError, which the source's `_float` does not catch.
    expect(sessionFloat(2n ** 1024n)).toBeNull()
  })
})
