// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Boundary regressions of the runtime pause driver router (issues #576/#668):
 * the exact printer/driver identity routing and the refusal of a target that
 * is not available.
 *
 * In-process fakes only: no server, browser, hardware or external service.
 * The single file this suite writes is a made-up KobraLink credential in the
 * task's own temporary directory; no configured key or operator data is read.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, test } from 'vitest'
import {
  createPrinterBindingRegistry,
  provisionFlashforgePrinter,
  provisionKobraLinkPrinter,
  provisionKobraXPrinter,
  provisionPhotonResinPrinter,
  type PrinterBinding,
} from '../../packages/connector/src/control/printer-binding.ts'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import { createPauseDriverRouter } from '../../packages/connector/src/runtime/pause-driver-router.ts'
import { PHOTON_RESIN_UNREPORTED_FIRMWARE } from '../../packages/connector/src/anycubic-resin/qualification.ts'
import type { PhotonResinSession } from '../../packages/connector/src/anycubic-resin/session.ts'
import type { KobraLinkFetch } from '../../packages/connector/src/kobralink/client.ts'

const limits = {
  maxMessageBytes: 4096,
  connectTimeoutMs: 2000,
  requestTimeoutMs: 2000,
  staleAfterMs: 2000,
  reconnectMinMs: 100,
  reconnectMaxMs: 100,
}
const clock = { monotonicNow: () => performance.now() }
const tempRoot = mkdtempSync(join(tmpdir(), 'router-boundaries-'))

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

/** The refusal reason the router must report for a command it never sends. */
function refusal(reason: string) {
  return (error: unknown) =>
    error instanceof DriverRefusalError && error.refusal === reason
}

function scope(printerKey: string) {
  return {
    assignment_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    printer_key: printerKey,
  }
}

/**
 * A KobraLink bridge that never listens: every request is answered by the
 * fake transport, so no socket is opened and no printer is addressed.
 */
function kobraBridge() {
  const calls: string[] = []
  const writes: string[] = []
  const origin = 'http://127.0.0.1:19080'
  const id = 'synthetic_printer'
  const deviceId = 'synthetic_device'
  const credentialFile = join(tempRoot, `kobra-${randomUUID()}.json`)
  const binding = {
    backend: 'kobralink' as const,
    version: 2 as const,
    bridgeInstance: 'synthetic-bridge',
    origin,
    deviceId,
    id,
    printerKey: 'kobra-1',
    revision: 1,
    credentialFile,
  }
  writeFileSync(
    credentialFile,
    JSON.stringify({
      version: 1,
      bridgeInstance: binding.bridgeInstance,
      origin,
      deviceId,
      id,
      printerKey: binding.printerKey,
      revision: binding.revision,
      name: 'Synthetic Operator',
      email: 'synthetic.operator@example.invalid',
      password: 'synthetic-password',
    }),
  )
  chmodSync(credentialFile, 0o600)
  const fetch: KobraLinkFetch = async (url, init) => {
    const path = new URL(url).pathname
    calls.push(`${init.method ?? 'GET'} ${path}`)
    if (path.startsWith('/api/auth/'))
      return new Response(null, {
        status: 200,
        headers: {
          'set-cookie':
            'better-auth.session_token=synthetic-token; Path=/; HttpOnly',
        },
      })
    if (init.method === 'POST') {
      writes.push(path)
      return new Response(null, { status: 204 })
    }
    return Response.json({
      id,
      deviceId,
      name: 'Synthetic Kobra',
      live: {
        connected: true,
        updatedAt: Date.now(),
        printState: 'printing',
        progress: 0.2,
      },
    })
  }
  const printer = provisionKobraLinkPrinter(scope(binding.printerKey), binding)
  return { origin, printer, fetch, calls, writes }
}

/**
 * A resin session that reports one printing job and records every stop it is
 * asked to send. Nothing here reaches a printer.
 */
function resinSession(printerKey: string, options: { job?: boolean } = {}) {
  const stops: string[] = []
  const state = () => ({
    connected: true,
    camera: null,
    printer: {
      activity: 'free' as const,
      reportedState: 'idle',
      observedAt: Date.now(),
    },
    job:
      options.job === false
        ? null
        : {
            phase: 'printing' as const,
            reportedState: 'printing',
            taskId: '7',
            filename: 'job.pp1m',
            copyProgressPercent: null,
            progressPercent: 50,
            layer: 1,
            totalLayers: 2,
            estimatedVolumeMl: null,
            code: null,
            observedAt: Date.now(),
          },
    resinTemperature: null,
    releaseFilm: null,
    peripherals: null,
    localFiles: null,
    cameraStreaming: null,
  })
  const session = {
    state,
    refresh: async () => state(),
    close: async () => {},
    capabilities: () => ['status', 'job-report', 'print-stop'],
    async stopPrint(filename: string, authorize?: () => boolean) {
      if (authorize && !authorize())
        return {
          outcome: 'refused' as const,
          reason: 'Command authority was withdrawn',
          state: state(),
        }
      stops.push(filename)
      return { outcome: 'confirmed' as const, state: state() }
    },
  } as unknown as PhotonResinSession
  return { session, stops, printerKey }
}

function request(binding: PrinterBinding, signal: AbortSignal) {
  return {
    binding,
    signal,
    beforeSend: () => true,
  }
}

describe('pause driver router boundaries', () => {
  test('a printer family never offers the controls of another family', async () => {
    const bridge = kobraBridge()
    const resin = resinSession('resin-1')
    const router = createPauseDriverRouter({
      allowedOrigins: [bridge.origin],
      limits,
      clock,
      kobraLinkFetch: bridge.fetch,
      photonResinSessions: new Map([[resin.printerKey, resin.session]]),
      photonResinQualifiedWrites: [
        {
          operation: 'print-stop',
          model: 'Anycubic Photon P1 Max',
          firmwareVersion: PHOTON_RESIN_UNREPORTED_FIRMWARE,
        },
      ],
      observe: () => true,
    })
    const resinPrinter = provisionPhotonResinPrinter(scope('resin-1'), {
      printerKey: 'resin-1',
      model: 'Anycubic Photon P1 Max',
    })

    // The two families keep separate control lists in one router.
    expect(router.controls(bridge.printer)).toContain('set_speed')
    expect(router.controls(bridge.printer)).toContain('home')
    expect(router.controls(bridge.printer)).not.toContain('load_filament')
    expect(router.controls(bridge.printer)).not.toContain('emergency_stop')
    expect(router.controls(resinPrinter)).toEqual(['cancel'])

    // A control of another family is refused by the router, before the driver.
    const signal = new AbortController().signal
    await router.prepare({ binding: bridge.printer, signal })
    await expect(
      router.execute(
        'load_filament',
        { tray: 1 },
        request(bridge.printer, signal),
      ),
    ).rejects.toSatisfy(refusal('unsupported-action'))
    expect(bridge.writes).toEqual([])

    await router.prepare({ binding: resinPrinter, signal })
    await expect(
      router.execute(
        'set_temperature',
        { heater: 'extruder', target_c: 200 },
        request(resinPrinter, signal),
      ),
    ).rejects.toSatisfy(refusal('unsupported-action'))
    expect(resin.stops).toEqual([])

    await router.closeAttempt(bridge.printer)
    await router.closeAttempt(resinPrinter)
  })

  test('the same action reaches only the driver of its own printer family', async () => {
    const bridge = kobraBridge()
    const resin = resinSession('resin-1')
    const router = createPauseDriverRouter({
      allowedOrigins: [bridge.origin],
      limits,
      clock,
      kobraLinkFetch: bridge.fetch,
      photonResinSessions: new Map([[resin.printerKey, resin.session]]),
      photonResinQualifiedWrites: [
        {
          operation: 'print-stop',
          model: 'Anycubic Photon P1 Max',
          firmwareVersion: PHOTON_RESIN_UNREPORTED_FIRMWARE,
        },
      ],
      observe: () => true,
    })
    const resinPrinter = provisionPhotonResinPrinter(scope('resin-1'), {
      printerKey: 'resin-1',
      model: 'Anycubic Photon P1 Max',
    })
    const signal = new AbortController().signal
    await router.prepare({ binding: bridge.printer, signal })
    await router.prepare({ binding: resinPrinter, signal })

    // Both families offer `cancel`; each printer keeps its own driver.
    expect(router.controls(bridge.printer)).toContain('cancel')
    expect(router.controls(resinPrinter)).toContain('cancel')

    await expect(
      router.execute('cancel', {}, request(resinPrinter, signal)),
    ).resolves.toEqual({ acknowledged: true })
    expect(resin.stops).toEqual(['job.pp1m'])
    expect(bridge.writes).toEqual([])

    await expect(
      router.execute('cancel', {}, request(bridge.printer, signal)),
    ).resolves.toEqual({ acknowledged: true })
    expect(bridge.writes).toEqual([
      '/api/v1/printers/synthetic_printer/print/cancel',
    ])
    expect(resin.stops).toEqual(['job.pp1m'])

    await router.closeAttempt(bridge.printer)
    await router.closeAttempt(resinPrinter)
  })

  test('an unavailable action and an invalid command are different refusals', async () => {
    const bridge = kobraBridge()
    const router = createPauseDriverRouter({
      allowedOrigins: [bridge.origin],
      limits,
      clock,
      kobraLinkFetch: bridge.fetch,
      observe: () => true,
    })
    const signal = new AbortController().signal

    // The bridge has no emergency stop endpoint: that action is not offered.
    await router.prepare({ binding: bridge.printer, signal })
    await expect(
      router.execute('emergency_stop', {}, request(bridge.printer, signal)),
    ).rejects.toSatisfy(refusal('unsupported-action'))
    expect(bridge.writes).toEqual([])
    await router.closeAttempt(bridge.printer)

    // An offered action with arguments that do not match it is a bad command.
    await router.prepare({ binding: bridge.printer, signal })
    await expect(
      router.execute(
        'set_temperature',
        { heater: 'extruder' },
        request(bridge.printer, signal),
      ),
    ).rejects.toSatisfy(refusal('invalid-command'))
    expect(bridge.writes).toEqual([])
    await router.closeAttempt(bridge.printer)
  })

  test('the connector ceiling is enforced in the router, exactly at the limit', async () => {
    const bridge = kobraBridge()
    const router = createPauseDriverRouter({
      allowedOrigins: [bridge.origin],
      limits,
      clock,
      kobraLinkFetch: bridge.fetch,
      controlLimits: { extruder: 250, bed: 100, chamber: 0 },
      observe: () => true,
    })
    const signal = new AbortController().signal

    await router.prepare({ binding: bridge.printer, signal })
    await expect(
      router.execute(
        'set_temperature',
        { heater: 'extruder', target_c: 251 },
        request(bridge.printer, signal),
      ),
    ).rejects.toSatisfy(refusal('invalid-command'))
    expect(bridge.writes).toEqual([])
    await router.closeAttempt(bridge.printer)

    // The ceiling itself still reaches the bridge.
    await router.prepare({ binding: bridge.printer, signal })
    await expect(
      router.execute(
        'set_temperature',
        { heater: 'extruder', target_c: 250 },
        request(bridge.printer, signal),
      ),
    ).resolves.toEqual({ acknowledged: true })
    expect(bridge.writes).toEqual([
      '/api/v1/printers/synthetic_printer/temperature',
    ])
    await router.closeAttempt(bridge.printer)
  })

  test('a retired assignment has no controls and opens no driver', async () => {
    const registry = createPrinterBindingRegistry({
      allowedOrigins: ['http://127.0.0.1:17125'],
    })
    const printer = registry.provision({
      ...scope('retired-1'),
      moonraker_origin: 'http://127.0.0.1:17125',
    })
    const router = createPauseDriverRouter({
      allowedOrigins: ['http://127.0.0.1:17125'],
      limits,
      clock,
      observe: () => true,
    })
    const signal = new AbortController().signal

    registry.retire(printer)
    expect(router.controls(printer)).toEqual([])
    await expect(router.prepare({ binding: printer, signal })).rejects.toThrow()
    await expect(
      router.execute('pause', {}, request(printer, signal)),
    ).rejects.toThrow()
  })

  test('detection never reaches a Moonraker endpoint for another family', async () => {
    const bridge = kobraBridge()
    const router = createPauseDriverRouter({
      allowedOrigins: [bridge.origin],
      limits,
      clock,
      kobraLinkFetch: bridge.fetch,
      observe: () => true,
    })

    // A KobraLink printer has no Moonraker origin: detection resolves with the
    // family's own controls instead of reading a printer.objects.list.
    await expect(router.detect(bridge.printer)).resolves.toEqual(
      router.controls(bridge.printer),
    )
    expect(bridge.calls).toEqual([])
  })

  test('the result window follows the printer family and the action', () => {
    const bridge = kobraBridge()
    const flashforge = provisionFlashforgePrinter(scope('flashforge-1'), {
      family: 'flashforge',
      printerKey: 'flashforge-1',
      origin: 'http://127.0.0.1:19081',
      credentialFile: join(tempRoot, 'flashforge-credentials.json'),
      expect: { serialNumber: 'SYNTHETIC', model: 'AD5X' },
      simulated: true,
    })
    const kobraX = provisionKobraXPrinter(scope('kobra-x-1'), {
      printerKey: 'kobra-x-1',
      host: '127.0.0.1',
      modelId: '20030',
      deviceId: 'synthetic',
      clientCertFile: join(tempRoot, 'kobra-x-cert.pem'),
      pinSha256: 'a'.repeat(64),
    })
    const router = createPauseDriverRouter({
      allowedOrigins: [bridge.origin],
      limits,
      clock,
      kobraLinkFetch: bridge.fetch,
      observe: () => true,
    })

    // The slow material swap has its own window, and only that action does.
    expect(
      router.resultWindowMs?.(flashforge, 'load_filament'),
    ).toBeGreaterThan(0)
    expect(router.resultWindowMs?.(flashforge, 'pause')).toBeUndefined()

    // Another family never inherits that window for the same action.
    expect(
      router.resultWindowMs?.(bridge.printer, 'load_filament'),
    ).toBeUndefined()
    expect(router.resultWindowMs?.(kobraX, 'emergency_stop')).toBeUndefined()
    expect(router.resultWindowMs?.(kobraX, 'pause')).toBeGreaterThan(0)
  })

  test('the single-operation path serves only the printer that offers it', async () => {
    const resin = resinSession('resin-1')
    const router = createPauseDriverRouter({
      allowedOrigins: [],
      limits,
      clock,
      photonResinSessions: new Map([[resin.printerKey, resin.session]]),
      photonResinQualifiedWrites: [
        {
          operation: 'print-stop',
          model: 'Anycubic Photon P1 Max',
          firmwareVersion: PHOTON_RESIN_UNREPORTED_FIRMWARE,
        },
      ],
      observe: () => true,
    })
    const resinPrinter = provisionPhotonResinPrinter(scope('resin-1'), {
      printerKey: 'resin-1',
      model: 'Anycubic Photon P1 Max',
    })
    const signal = new AbortController().signal
    await router.prepare({ binding: resinPrinter, signal })

    // A resin printer offers the stop only: another lifecycle action is
    // refused before the driver runs, with the family's own reason.
    await expect(
      router.pauseOnce({
        action: 'pause',
        args: {},
        binding: resinPrinter,
        signal,
        beforeSend: () => true,
      }),
    ).rejects.toSatisfy(refusal('unsupported-action'))
    expect(resin.stops).toEqual([])

    // The offered action still reaches its own driver.
    await expect(
      router.pauseOnce({
        action: 'cancel',
        args: {},
        binding: resinPrinter,
        signal,
        beforeSend: () => true,
      }),
    ).resolves.toEqual({ acknowledged: true })
    expect(resin.stops).toEqual(['job.pp1m'])
    await router.closeAttempt(resinPrinter)
  })
})
