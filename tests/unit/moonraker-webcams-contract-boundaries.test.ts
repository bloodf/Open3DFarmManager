import { describe, expect, it, vi } from 'vitest'
import { PrinterDetailStreamUpdate } from '../../packages/farm-protocol/src/printer-detail.ts'
import { listDetailWebcams } from '../../packages/connector/src/moonraker/control-webcams.ts'

// Fake transport only: every case answers the JSON-RPC call in process.
const transport = (result: unknown) =>
  vi.fn<(method: string) => Promise<unknown>>().mockResolvedValue(result)
const list = (...webcams: unknown[]) =>
  listDetailWebcams(transport({ webcams }))
const frame = (webcams: unknown) =>
  PrinterDetailStreamUpdate.safeParse({
    v: 1,
    t: 'detail.update',
    printerKey: 'printer-1',
    seq: 0,
    capabilities: ['webcams'],
    detail: { webcams },
  })

describe('Moonraker detail webcam list', () => {
  it('reads once, with the list method only and no parameters', async () => {
    const request = transport({ webcams: [{ name: 'c', enabled: false }] })
    await listDetailWebcams(request)
    expect(request.mock.calls).toEqual([['server.webcams.list']])
  })

  it('reports a printer with no cameras as an empty list', async () => {
    const webcams = await list()
    expect(webcams).toEqual([])
    expect(frame(webcams).success).toBe(true)
  })

  it.each([
    ['no result', undefined],
    ['a null result', null],
    ['an array result', []],
    ['no webcams member', {}],
    ['a null webcams member', { webcams: null }],
    ['a keyed webcams member', { webcams: { c: { name: 'c' } } }],
    [
      'an oversized catalogue',
      { webcams: Array.from({ length: 257 }, () => ({ name: 'c' })) },
    ],
  ])('rejects %s instead of claiming no cameras', async (_label, result) => {
    const request = transport(result)
    await expect(listDetailWebcams(request)).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('propagates a transport failure without retrying', async () => {
    const failure = new Error('Moonraker unavailable')
    const rejected = vi.fn().mockRejectedValue(failure)
    await expect(listDetailWebcams(rejected)).rejects.toBe(failure)
    expect(rejected).toHaveBeenCalledTimes(1)

    const thrown = vi.fn(() => {
      throw failure
    })
    await expect(listDetailWebcams(thrown)).rejects.toBe(failure)
    expect(thrown).toHaveBeenCalledTimes(1)
  })

  it('drops malformed entries and keeps the valid ones in order', async () => {
    const webcams = await list(
      null,
      'camera',
      [],
      { uid: 'nameless' },
      { name: '' },
      { name: 7 },
      { name: 'n'.repeat(129) },
      { name: 'first' },
      { name: 'second' },
    )
    expect(webcams.map((webcam) => webcam.name)).toEqual(['first', 'second'])
  })

  it('keeps disabled cameras and never enables a malformed flag', async () => {
    const webcams = await list(
      { name: 'absent' },
      { name: 'on', enabled: true },
      { name: 'off', enabled: false },
      { name: 'text', enabled: 'true' },
      { name: 'number', enabled: 1 },
      { name: 'null', enabled: null },
    )
    expect(webcams.map(({ name, enabled }) => [name, enabled])).toEqual([
      ['absent', true],
      ['on', true],
      ['off', false],
      ['text', false],
      ['number', false],
      ['null', false],
    ])
  })

  it('defaults absent or malformed identity and orientation', async () => {
    const defaults = {
      uid: null,
      enabled: true,
      rotation: 0,
      flipHorizontal: false,
      flipVertical: false,
    }
    expect(
      await list(
        { name: 'absent' },
        {
          name: 'malformed',
          uid: 7,
          rotation: '90',
          flip_horizontal: 'true',
          flip_vertical: 1,
        },
        { name: 'bounds', uid: 'u'.repeat(129), rotation: 45 },
        { name: 'empty', uid: '' },
      ),
    ).toEqual(
      ['absent', 'malformed', 'bounds', 'empty'].map((name) => ({
        ...defaults,
        name,
      })),
    )
  })

  it('never forwards addresses, services or unknown fields', async () => {
    const secret = 'camera-secret.example.invalid'
    const webcams = await list({
      uid: 'cam-1',
      name: 'chamber',
      service: 'mjpegstreamer',
      location: secret,
      stream_url: `http://user:token@${secret}/stream`,
      snapshot_url: '/webcam/?action=snapshot',
      target_fps: 15,
      extra_data: { token: secret },
      rotation: 270,
      flip_horizontal: true,
      flip_vertical: true,
    })
    expect(webcams).toStrictEqual([
      {
        uid: 'cam-1',
        name: 'chamber',
        enabled: true,
        rotation: 270,
        flipHorizontal: true,
        flipVertical: true,
      },
    ])
    expect(frame(webcams).success).toBe(true)
  })

  // One refused entry would make the Connector drop the whole detail frame.
  it('stays within the wire contract for hostile text and long lists', async () => {
    const lone = '\uD800'
    const webcams = await list(
      { uid: lone.repeat(128), name: lone.repeat(128) },
      { uid: `a${lone}`, name: `\uDC00b` },
      ...Array.from({ length: 254 }, (_, index) => ({ name: `cam-${index}` })),
    )
    expect(webcams).toHaveLength(8)
    expect(webcams[0]).toMatchObject({
      uid: '�'.repeat(128),
      name: '�'.repeat(128),
    })
    expect(webcams[1]).toMatchObject({ uid: 'a�', name: '�b' })
    expect(frame(webcams).success).toBe(true)
  })
})
