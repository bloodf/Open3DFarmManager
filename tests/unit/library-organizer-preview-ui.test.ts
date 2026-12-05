// SPDX-License-Identifier: AGPL-3.0-or-later
// Organizer preview browser state: the real controller drives a literal
// mocked fetch, so each test sees the exact request a page click sends and
// the state the page and component render.

import { describe, expect, test, vi } from 'vitest'
import {
  createOrganizerPreviewController,
  describeView,
  parsePreviewChoices,
  plateOptions,
  previewUnsupportedReason,
  projectBed,
  type PreviewContext,
  type PreviewFetch,
  type PreviewState,
} from '../../apps/farm/app/utils/library-organizer-preview.ts'

const FARM_A = '11111111-1111-4111-8111-111111111111'
const FARM_B = '22222222-2222-4222-8222-222222222222'
const VERSION_1 = '33333333-3333-4333-8333-333333333333'
const VERSION_2 = '44444444-4444-4444-8444-444444444444'
const SHA_1 = 'a'.repeat(64)
const SHA_2 = 'b'.repeat(64)

const context = (
  over: Partial<PreviewContext['version']> = {},
  farmId = FARM_A,
): PreviewContext => ({
  farmId,
  version: {
    id: VERSION_1,
    sha256: SHA_1,
    kind: '3mf',
    storageLocation: 'server',
    plateCount: 3,
    deletedAt: null,
    purgedAt: null,
    ...over,
  },
})

const choices = { plate: '2', spacingMm: '2,5', quarterTurns: true }

const proposal = (plate = 2) => ({
  ok: true,
  proposal: {
    planDigest: 'f'.repeat(64),
    plate,
    plateCount: 3,
    bedMm: { minX: 10, minY: -5, maxX: 110, maxY: 45 },
    effectiveSpacingMm: 3,
    items: [
      {
        key: { buildIndex: 0, objectId: '7', occurrence: 0, name: 'Suporte' },
        quarterTurns: 1,
        beforeMm: { minX: 20, minY: 0, maxX: 40, maxY: 10 },
        afterMm: { minX: 10, minY: 35, maxX: 20, maxY: 45 },
      },
    ],
  },
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function harness() {
  const calls: { url: string; options: Parameters<PreviewFetch>[1] }[] = []
  const replies: ReturnType<typeof deferred<unknown>>[] = []
  const fetch = vi.fn<PreviewFetch>((url, options) => {
    calls.push({ url, options })
    const reply = deferred<unknown>()
    replies.push(reply)
    return reply.promise
  })
  const states: PreviewState[] = []
  const controller = createOrganizerPreviewController({
    fetch,
    onChange: (state) => states.push(state),
  })
  return { calls, replies, fetch, states, controller }
}

const httpError = (status: number, message?: string) =>
  Object.assign(new Error('request failed'), {
    response: { status },
    data: message === undefined ? undefined : { message },
  })

describe('organizer preview request', () => {
  test('sends exactly the selected farm, version, digest and choices', async () => {
    const { calls, replies, controller } = harness()
    controller.setInput(context(), choices)
    expect(controller.state()).toEqual({ status: 'idle' })
    const done = controller.generate()
    expect(controller.state()).toEqual({ status: 'busy' })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(
      `/api/farms/${FARM_A}/library/versions/${VERSION_1}/organize-preview`,
    )
    expect(calls[0]!.options).toEqual({
      method: 'POST',
      body: {
        sha256: SHA_1,
        choices: { plate: 2, spacingMm: 2.5, quarterTurns: true },
      },
      signal: expect.any(AbortSignal),
      retry: 0,
      timeout: 60_000,
    })
    replies[0]!.resolve(proposal())
    await done
    const state = controller.state()
    expect(state.status).toBe('ready')
    // Domain values only: the plan digest and object ids never reach the view.
    expect(state).toEqual({
      status: 'ready',
      view: {
        plate: 2,
        plateCount: 3,
        bed: { minX: 10, minY: -5, maxX: 110, maxY: 45 },
        effectiveSpacingMm: 3,
        items: [
          {
            id: 'item-0',
            name: 'Suporte',
            quarterTurns: 1,
            before: { minX: 20, minY: 0, maxX: 40, maxY: 10 },
            after: { minX: 10, minY: 35, maxX: 20, maxY: 45 },
          },
        ],
      },
    })
    expect(JSON.stringify(state)).not.toContain('f'.repeat(64))
    expect(JSON.stringify(state)).not.toContain('objectId')
  })

  test('duplicate clicks while busy send one request', async () => {
    const { fetch, replies, controller } = harness()
    controller.setInput(context(), choices)
    const first = controller.generate()
    await controller.generate()
    await controller.generate()
    expect(fetch).toHaveBeenCalledTimes(1)
    replies[0]!.resolve(proposal())
    await first
    expect(controller.state().status).toBe('ready')
  })

  test('nothing is requested until the user generates', () => {
    const { fetch, controller } = harness()
    controller.setInput(context(), choices)
    controller.setInput(context(), { ...choices, spacingMm: '4' })
    controller.setInput(context(), { ...choices, quarterTurns: false })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('source and input changes', () => {
  test('a choice change clears the proposal', async () => {
    const { replies, controller } = harness()
    controller.setInput(context(), choices)
    const done = controller.generate()
    replies[0]!.resolve(proposal())
    await done
    expect(controller.state().status).toBe('ready')
    controller.setInput(context(), { ...choices, spacingMm: '5' })
    expect(controller.state()).toEqual({ status: 'idle' })
  })

  test('a version or digest change aborts and ignores the late reply', async () => {
    const { calls, replies, controller } = harness()
    controller.setInput(context(), choices)
    const done = controller.generate()
    controller.setInput(context({ id: VERSION_2, sha256: SHA_2 }), choices)
    expect(calls[0]!.options.signal.aborted).toBe(true)
    replies[0]!.resolve(proposal())
    await done
    expect(controller.state()).toEqual({ status: 'idle' })
  })

  test('a late reply from another farm is ignored', async () => {
    const { calls, replies, controller } = harness()
    controller.setInput(context(), choices)
    const first = controller.generate()
    controller.setInput(context({}, FARM_B), choices)
    const second = controller.generate()
    expect(calls[1]!.url).toBe(
      `/api/farms/${FARM_B}/library/versions/${VERSION_1}/organize-preview`,
    )
    // The superseded farm-A reply lands last and must not replace farm B.
    replies[1]!.resolve(proposal(2))
    await second
    const farmB = controller.state()
    replies[0]!.resolve({
      ...proposal(2),
      proposal: { ...proposal(2).proposal, effectiveSpacingMm: 9 },
    })
    await first
    expect(controller.state()).toBe(farmB)
    expect(controller.state()).toMatchObject({
      status: 'ready',
      view: { effectiveSpacingMm: 3 },
    })
  })

  test('a late failure after a change is ignored', async () => {
    const { replies, controller } = harness()
    controller.setInput(context(), choices)
    const done = controller.generate()
    controller.setInput(context(), { ...choices, plate: '1' })
    replies[0]!.reject(httpError(503))
    await done
    expect(controller.state()).toEqual({ status: 'idle' })
  })

  test('dispose aborts the request and stops updates', async () => {
    const { calls, replies, states, controller } = harness()
    controller.setInput(context(), choices)
    const done = controller.generate()
    const seen = states.length
    controller.dispose()
    expect(calls[0]!.options.signal.aborted).toBe(true)
    replies[0]!.resolve(proposal())
    await done
    expect(states).toHaveLength(seen)
    await controller.generate()
    expect(calls).toHaveLength(1)
  })
})

describe('failures', () => {
  test('a failure is shown once and never retried automatically', async () => {
    const { fetch, replies, controller } = harness()
    controller.setInput(context(), choices)
    const done = controller.generate()
    replies[0]!.reject(httpError(503, 'Biblioteca indisponível.'))
    await done
    expect(controller.state()).toEqual({
      status: 'error',
      outcome: 'unknown',
      message:
        'Não foi possível gerar a prévia. Nada foi alterado. Gere a prévia novamente quando quiser.',
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(fetch).toHaveBeenCalledTimes(1)
    // Only a new explicit click sends again.
    void controller.generate()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test('a domain refusal shows its pt-BR reason', async () => {
    const { replies, controller } = harness()
    controller.setInput(context(), choices)
    const done = controller.generate()
    replies[0]!.reject(httpError(422, 'Os objetos não cabem na placa.'))
    await done
    expect(controller.state()).toEqual({
      status: 'error',
      outcome: 'refused',
      message: 'Os objetos não cabem na placa.',
    })
  })

  test('an unsafe server message is replaced by fixed copy', async () => {
    const { replies, controller } = harness()
    controller.setInput(context(), choices)
    const done = controller.generate()
    replies[0]!.reject(httpError(422, '<script>x</script>'))
    await done
    expect(controller.state()).toMatchObject({
      outcome: 'refused',
      message: 'O arquivo não permite gerar a prévia com estas escolhas.',
    })
  })

  test('a reply for another plate or a malformed rectangle is unknown', async () => {
    const { replies, controller } = harness()
    controller.setInput(context(), choices)
    let done = controller.generate()
    replies[0]!.resolve(proposal(1))
    await done
    expect(controller.state()).toMatchObject({
      status: 'error',
      outcome: 'unknown',
    })
    done = controller.generate()
    const bad = proposal()
    replies[1]!.resolve({
      ...bad,
      proposal: {
        ...bad.proposal,
        bedMm: { minX: 0, minY: 0, maxX: 0, maxY: 10 },
      },
    })
    await done
    expect(controller.state()).toMatchObject({
      status: 'error',
      outcome: 'unknown',
    })
  })

  test('invalid spacing is refused locally without a request', async () => {
    const { fetch, controller } = harness()
    controller.setInput(context(), { ...choices, spacingMm: '21' })
    await controller.generate()
    expect(fetch).not.toHaveBeenCalled()
    expect(controller.state()).toEqual({
      status: 'error',
      outcome: 'refused',
      message:
        'Informe um espaçamento entre 0 e 20 mm, com até duas casas decimais.',
    })
  })
})

describe('eligibility', () => {
  test('only live server 3MF versions with known plates are eligible', async () => {
    expect(previewUnsupportedReason(context())).toBeNull()
    expect(
      previewUnsupportedReason(context({ storageLocation: 'connector' })),
    ).toBe(
      'A prévia de organização não está disponível para arquivos guardados no Connector.',
    )
    expect(previewUnsupportedReason(context({ kind: 'gcode' }))).toBe(
      'A prévia de organização vale apenas para arquivos .3mf.',
    )
    expect(previewUnsupportedReason(context({ deletedAt: 1 }))).toBe(
      'Esta versão foi excluída. A prévia não está disponível.',
    )
    expect(previewUnsupportedReason(context({ plateCount: 0 }))).toBe(
      'O número de placas desta versão não foi informado. A prévia não está disponível.',
    )
    const { fetch, controller } = harness()
    controller.setInput(context({ storageLocation: 'connector' }), choices)
    await controller.generate()
    expect(fetch).not.toHaveBeenCalled()
    expect(controller.state()).toMatchObject({ status: 'unsupported' })
  })

  test('plate choices come from the version metadata only', () => {
    expect(plateOptions({ plateCount: 3 })).toEqual([1, 2, 3])
    expect(plateOptions({ plateCount: Number.NaN })).toEqual([])
    expect(
      parsePreviewChoices({ plateCount: 3 }, { ...choices, plate: '4' }),
    ).toEqual({
      ok: false,
      field: 'plate',
      message: 'Escolha uma placa do arquivo.',
    })
  })
})

describe('projection', () => {
  test('a nonzero bed minimum and +Y up map to screen coordinates', () => {
    const bed = { minX: 10, minY: -5, maxX: 110, maxY: 45 }
    const view = projectBed(bed, 200)
    expect(view.height).toBe(100)
    // Bed corner (minX, maxY) is the screen origin.
    expect(view.rect({ minX: 10, minY: 35, maxX: 20, maxY: 45 })).toEqual({
      x: 0,
      y: 0,
      width: 20,
      height: 20,
    })
    // Bed corner (maxX, minY) touches the bottom-right edge.
    expect(view.rect({ minX: 100, minY: -5, maxX: 110, maxY: 0 })).toEqual({
      x: 180,
      y: 90,
      width: 20,
      height: 10,
    })
  })

  test('the text alternative states domain values only', () => {
    const { controller, replies } = harness()
    controller.setInput(context(), choices)
    const done = controller.generate()
    replies[0]!.resolve(proposal())
    return done.then(() => {
      const state = controller.state()
      if (state.status !== 'ready') throw new Error('expected ready')
      const text = describeView(state.view)
      expect(text.summary).toBe(
        'Placa 2 de 3: área de impressão X 10,0 a 110,0 mm, Y -5,0 a 45,0 mm. Espaçamento usado: 3,0 mm. 1 objeto(s).',
      )
      expect(text.rows).toEqual([
        {
          id: 'item-0',
          cells: {
            name: 'Suporte',
            before: 'X 20,0 a 40,0 mm, Y 0,0 a 10,0 mm',
            after: 'X 10,0 a 20,0 mm, Y 35,0 a 45,0 mm',
            turns: '90° no sentido anti-horário',
          },
        },
      ])
    })
  })
})
