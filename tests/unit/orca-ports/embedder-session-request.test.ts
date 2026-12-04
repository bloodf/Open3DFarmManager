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
    [{ part: 2 }, 'bad_request', 'part is out of range'],
    [{ part: 0, tri: 100 }, 'bad_part', 'pockets go on model parts only'],
    [{ tri: 0.5 }, 'bad_request', 'tri is out of range'],
    [{ tri: 2 }, 'bad_request', 'tri is out of range'],
    [{ tri: 1, point: null }, 'bad_triangle', 'the face has no area'],
    [{ point: [] }, 'bad_request', 'point is [x, y, z]'],
    [{ point: [0, '1', 0] }, 'bad_request', 'v must be a number'],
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
  ])('coerces settings floats like the source for %j', (raw, expected) => {
    expect(sessionFloat(raw)).toBe(expected)
  })
})
