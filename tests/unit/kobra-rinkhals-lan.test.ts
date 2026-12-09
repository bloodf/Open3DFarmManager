import { describe, expect, it } from 'vitest'
import {
  KobraRinkhalsError,
  KobraRinkhalsLanClient,
  RINKHALS_HEAT_ENABLED,
  type FetchLike,
} from '../../apps/farm/server/utils/kobra-rinkhals-lan.ts'

interface RecordedCall {
  url: string
  init: RequestInit | undefined
}

function createMockFetch(
  responder: (url: string, init?: RequestInit) => Response = () =>
    new Response(JSON.stringify({ result: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
) {
  const calls: RecordedCall[] = []
  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString()
    calls.push({ url, init })
    return responder(url, init)
  }
  return { calls, fetchImpl }
}

describe('KobraRinkhalsLanClient', () => {
  it('permanently disables heating via RINKHALS_HEAT_ENABLED = false', () => {
    expect(RINKHALS_HEAT_ENABLED).toBe(false)
  })

  describe('baseUrl validation', () => {
    it('normalizes valid http and https base URLs', () => {
      const { fetchImpl } = createMockFetch()
      const httpClient = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125///',
        fetchImpl,
      )
      const httpsClient = new KobraRinkhalsLanClient(
        'https://kobra.lan/moonraker/',
        fetchImpl,
      )
      expect(httpClient.baseUrl).toBe('http://192.0.2.10:7125')
      expect(httpsClient.baseUrl).toBe('https://kobra.lan/moonraker')
    })

    it.each([
      '',
      'not-a-url',
      'ftp://192.0.2.10:7125',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'http://192.0.2.10:7125\r\nX-Inject: 1',
      'http://192.0.2.10:7125\n',
      'http://192.0.2.10:7125\u0000',
      ' http://192.0.2.10:7125',
      'http://user:pass@192.0.2.10:7125',
      'http://192.0.2.10:7125?debug=1',
      'http://192.0.2.10:7125#frag',
    ])('rejects invalid baseUrl %j with INVALID_BASE_URL', (badUrl) => {
      const { calls, fetchImpl } = createMockFetch()
      expect(() => new KobraRinkhalsLanClient(badUrl, fetchImpl)).toThrowError(
        KobraRinkhalsError,
      )
      try {
        new KobraRinkhalsLanClient(badUrl, fetchImpl)
      } catch (err) {
        expect(err).toBeInstanceOf(KobraRinkhalsError)
        expect((err as KobraRinkhalsError).code).toBe('INVALID_BASE_URL')
      }
      expect(calls).toHaveLength(0)
    })
  })

  describe('hard refusals (zero HTTP calls)', () => {
    it('refuses setNozzleTemp, setBedTemp, setChamberTemp, and dryStart with RINKHALS_HEAT_DISABLED and 0 HTTP calls', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      const refusals = [
        () => client.setNozzleTemp(210),
        () => client.setBedTemp(60),
        () => client.setChamberTemp(45),
        () => client.dryStart(55, 120),
      ]

      for (const invoke of refusals) {
        await expect(invoke()).rejects.toMatchObject({
          name: 'KobraRinkhalsError',
          code: 'RINKHALS_HEAT_DISABLED',
        })
      }

      expect(calls).toHaveLength(0)
    })

    it('refuses startPrint with NOT_LAN and 0 HTTP calls', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await expect(client.startPrint('benchy.gcode')).rejects.toMatchObject({
        name: 'KobraRinkhalsError',
        code: 'NOT_LAN',
      })
      expect(calls).toHaveLength(0)
    })
  })

  describe('safe LAN Moonraker commands', () => {
    it('queries printer status objects via GET /printer/objects/query', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await client.getStatus(['webhooks', 'print_stats', 'toolhead'])

      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe(
        'http://192.0.2.10:7125/printer/objects/query?webhooks&print_stats&toolhead',
      )
      expect(calls[0]?.init?.method).toBe('GET')
    })

    it('lists files via GET /server/files/list', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await client.listFiles()

      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe(
        'http://192.0.2.10:7125/server/files/list?root=gcodes',
      )
      expect(calls[0]?.init?.method).toBe('GET')
    })

    it('uploads store_only with explicit print=false and never auto-starts', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await client.uploadStoreOnly({
        filename: 'cube.gcode',
        content: new TextEncoder().encode('; test gcode\nG28\n'),
      })

      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe('http://192.0.2.10:7125/server/files/upload')
      expect(calls[0]?.init?.method).toBe('POST')
      const body = calls[0]?.init?.body
      expect(body).toBeInstanceOf(FormData)
      const form = body as FormData
      expect(form.get('root')).toBe('gcodes')
      expect(form.get('print')).toBe('false')
      const uploaded = form.get('file')
      expect(uploaded).toBeInstanceOf(File)
      expect((uploaded as File).name).toBe('cube.gcode')
    })

    it('rejects path traversal filenames in uploadStoreOnly with 0 HTTP calls', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await expect(
        client.uploadStoreOnly({ filename: '../escape.gcode', content: 'G28' }),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
      await expect(
        client.uploadStoreOnly({ filename: '/abs.gcode', content: 'G28' }),
      ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
      expect(calls).toHaveLength(0)
    })

    it('sends pause, resume, and cancel to Moonraker print endpoints', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await client.pause()
      await client.resume()
      await client.cancel()

      expect(calls.map((c) => [c.init?.method, c.url])).toEqual([
        ['POST', 'http://192.0.2.10:7125/printer/print/pause'],
        ['POST', 'http://192.0.2.10:7125/printer/print/resume'],
        ['POST', 'http://192.0.2.10:7125/printer/print/cancel'],
      ])
    })

    it('sends exact Moonraker G-code payloads for dryStop, setFan, setLight, home, motorsOff, aceLoad, and aceUnload', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await client.dryStop()
      await client.setFan(50)
      await client.setFan(0)
      await client.setLight(true)
      await client.setLight(false)
      await client.home()
      await client.home(['x', 'Y'])
      await client.motorsOff()
      await client.aceLoad(2)
      await client.aceUnload()
      await client.aceUnload(1)

      const scripts = calls.map((call) => {
        expect(call.url).toBe('http://192.0.2.10:7125/printer/gcode/script')
        expect(call.init?.method).toBe('POST')
        return JSON.parse(String(call.init?.body)) as { script: string }
      })

      expect(scripts).toEqual([
        { script: 'ACE_STOP_DRYING' },
        { script: 'M106 S128' },
        { script: 'M106 S0' },
        { script: 'SET_PIN PIN=caselight VALUE=1' },
        { script: 'SET_PIN PIN=caselight VALUE=0' },
        { script: 'G28' },
        { script: 'G28 X Y' },
        { script: 'M84' },
        { script: 'ACE_CHANGE_TOOL TOOL=2' },
        { script: 'ACE_CHANGE_TOOL TOOL=-1' },
        { script: 'ACE_RETRACT INDEX=1' },
      ])
    })

    it('sends jog with G91 relative move followed by mandatory G90 absolute recovery', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await client.jog('x', -12.5, 2400)

      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe('http://192.0.2.10:7125/printer/gcode/script')
      expect(calls[0]?.init?.method).toBe('POST')
      const payload = JSON.parse(String(calls[0]?.init?.body)) as {
        script: string
      }
      expect(payload.script).toBe('G91\nG1 X-12.5 F2400\nG90')
      expect(payload.script.endsWith('\nG90')).toBe(true)
    })

    it('rejects invalid fan, jog, and ACE slot arguments with 0 HTTP calls', async () => {
      const { calls, fetchImpl } = createMockFetch()
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await expect(client.setFan(101)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      })
      await expect(client.setFan(-1)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      })
      await expect(client.jog('x', 0)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      })
      await expect(client.jog('x', 10, 0)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      })
      await expect(client.aceLoad(-1)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      })
      await expect(client.aceLoad(8)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      })
      expect(calls).toHaveLength(0)
    })

    it('surfaces Moonraker HTTP errors with status code', async () => {
      const { fetchImpl } = createMockFetch(
        () => new Response('Bad Gateway', { status: 502 }),
      )
      const client = new KobraRinkhalsLanClient(
        'http://192.0.2.10:7125',
        fetchImpl,
      )

      await expect(client.pause()).rejects.toMatchObject({
        name: 'KobraRinkhalsError',
        code: 'HTTP_ERROR',
        status: 502,
      })
    })
  })
})
