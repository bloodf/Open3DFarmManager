// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  current,
  emptySession,
  isCurrent,
  isPending,
  load,
  markApplied,
  newJob,
} from '../../../packages/shared/src/orca-embedder/embedder-session-lifecycle'

const first = '01234567-89ab-4def-8123-456789abcdef'
const second = 'fedcba98-7654-4321-8123-456789abcdef'
const third = '12345678-1234-4567-8123-456789abcdef'
const folder = {
  kind: 'created',
  folder: '/jobs/0123456789ab',
  sourcePath: '/jobs/0123456789ab/source.3mf',
} as const
const parsed = {
  kind: 'parsed',
  folder: '/jobs/0123456789ab',
  projectPath: 'C:\\models\\part-embedder-20260101-123456-abcdef.3mf',
  plate: 2,
  project: { objects: 3 },
} as const

function setup() {
  const started = newJob(emptySession<{ objects: number }>(), first, folder)
  if (!started.ok) throw new Error(started.detail)
  const loaded = load(started.value.state, started.value.id, parsed)
  if (!loaded.ok) throw new Error(loaded.detail)
  return loaded.value.state
}

describe('embedder session lifecycle', () => {
  it('creates and loads a project with the upstream copy stem', () => {
    const started = newJob(emptySession<{ objects: number }>(), first, folder)
    expect(started).toEqual({
      ok: true,
      value: {
        state: { job: null, pending: '0123456789ab', issued: ['0123456789ab'] },
        id: '0123456789ab',
        sourcePath: '/jobs/0123456789ab/source.3mf',
      },
    })
    if (!started.ok) throw new Error(started.detail)
    expect(load(started.value.state, started.value.id, parsed)).toEqual({
      ok: true,
      value: {
        state: {
          job: {
            id: '0123456789ab',
            folder: '/jobs/0123456789ab',
            stem: 'part',
            plate: 2,
            project: { objects: 3 },
            applied: false,
          },
          pending: null,
          issued: ['0123456789ab'],
        },
        job: {
          id: '0123456789ab',
          folder: '/jobs/0123456789ab',
          stem: 'part',
          plate: 2,
          project: { objects: 3 },
          applied: false,
        },
      },
    })
  })
  it('keeps a usable project while a new load is pending or fails', () => {
    const state = setup()
    const pending = newJob(state, second, folder)
    if (!pending.ok) throw new Error(pending.detail)
    expect(current(pending.value.state, '0123456789ab')).toEqual({
      ok: true,
      value: {
        id: '0123456789ab',
        folder: '/jobs/0123456789ab',
        stem: 'part',
        plate: 2,
        project: { objects: 3 },
        applied: false,
      },
    })
    expect(
      load(pending.value.state, pending.value.id, {
        kind: 'error',
        code: 'bad_3mf',
        detail: 'invalid archive',
      }),
    ).toEqual({ ok: false, code: 'bad_3mf', detail: 'invalid archive' })
    expect(isPending(pending.value.state, 'fedcba987654')).toBe(true)
    expect(current(pending.value.state, '0123456789ab').ok).toBe(true)
    expect(
      newJob(state, second, { kind: 'error', code: 'mkdir', detail: 'denied' }),
    ).toEqual({ ok: false, code: 'mkdir', detail: 'denied' })
  })
  it('refuses stale success and error completions after a newer load begins', () => {
    const a = newJob(setup(), second, folder)
    if (!a.ok) throw new Error(a.detail)
    const b = newJob(a.value.state, third, folder)
    if (!b.ok) throw new Error(b.detail)
    expect(load(b.value.state, a.value.id, parsed)).toEqual({
      ok: false,
      code: 'stale_job',
      detail: 'a newer load replaced this one',
    })
    expect(
      load(b.value.state, a.value.id, {
        kind: 'error',
        code: 'bad_3mf',
        detail: 'invalid archive',
      }),
    ).toEqual({
      ok: false,
      code: 'stale_job',
      detail: 'a newer load replaced this one',
    })
    expect(isPending(b.value.state, b.value.id)).toBe(true)
    expect(current(b.value.state, '0123456789ab').ok).toBe(true)
    const done = load(b.value.state, b.value.id, {
      ...parsed,
      projectPath: '.3mf',
      project: { objects: 0 },
    })
    if (!done.ok) throw new Error(done.detail)
    expect(done.value.job).toEqual({
      id: '123456781234',
      folder: '/jobs/0123456789ab',
      stem: '.3mf',
      plate: 2,
      project: { objects: 0 },
      applied: false,
    })
    expect(current(done.value.state, '0123456789ab')).toEqual({
      ok: false,
      code: 'stale_job',
      detail:
        'the project was loaded again or already applied; load it once more',
    })
  })
  it('refuses edits after apply but still recognizes the current job', () => {
    const applied = markApplied(setup(), '0123456789ab')
    expect(isCurrent(applied, '0123456789ab')).toBe(true)
    expect(current(applied, '0123456789ab')).toEqual({
      ok: false,
      code: 'stale_job',
      detail:
        'the project was loaded again or already applied; load it once more',
    })
    expect(current(markApplied(setup(), 'other'), '0123456789ab').ok).toBe(true)
  })
  it('rejects malformed and repeated UUID prefixes', () => {
    expect(
      newJob(setup(), '0123--4567-89ab-4def-8123-456789abcdef', folder),
    ).toEqual({ ok: false, code: 'bad_request', detail: 'invalid UUID' })
    expect(newJob(setup(), '0123456789ab40008000000000000000', folder)).toEqual(
      { ok: false, code: 'exists', detail: '0123456789ab' },
    )
  })
})
