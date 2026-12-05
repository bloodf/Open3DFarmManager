import { DriverRefusalError } from '../control/driver-refusal.ts'
import {
  FLASHFORGE_LOAD_WINDOW_MS,
  flashforgeUnqualifiedMessage,
  openFixedFlashforgeControl,
} from '../flashforge/control-driver.ts'
import {
  FLASHFORGE_CONTROLS,
  FLASHFORGE_QUALIFIED_WRITES,
  flashforgeWritesQualified,
  type FlashforgeQualification,
} from '../flashforge/qualification.ts'
import { readFlashforgeCredentials } from '../flashforge/config.ts'
import { createFlashforgeAdapter } from '../flashforge/index.ts'
import { readFlashforgePrinterBinding } from '../control/printer-binding.ts'
import type { PhotonResinSessions } from '../anycubic-resin/collection.ts'
import {
  openFixedPhotonResinControl,
  photonResinRefusalError,
} from '../anycubic-resin/control-driver.ts'
import {
  photonResinWriteQualified,
  type PhotonResinQualification,
} from '../anycubic-resin/qualification.ts'
import { photonResinStatus } from '../anycubic-resin/status.ts'
import { readPhotonResinPrinterBinding } from '../control/printer-binding.ts'
import { RESIN_LIBRARY_START_MESSAGE } from '../sdcp/models.ts'
import { openFixedHalotControl } from '../halot/control-driver.ts'
import {
  halotControls,
  halotUnqualifiedMessage,
  HALOT_START_MESSAGE,
  type HalotQualification,
} from '../halot/qualification.ts'
import { readHalotPrinterBinding } from '../control/printer-binding.ts'
import { advertisedMoonrakerMacros } from '../control/macro-support.ts'
import { openFixedKobraLinkControl } from '../kobralink/control-driver.ts'
import { KOBRALINK_CONTROLS } from '../kobralink/extended-control.ts'
import type { KobraLinkFetch } from '../kobralink/client.ts'
import { readKobraLinkPrinterBinding } from '../control/printer-binding.ts'
import { openFixedAnycubicControl } from '../anycubic/control-driver.ts'
import { readAnycubicFirmware } from '../anycubic/lan-control-driver.ts'
import {
  ANYCUBIC_LAN_START_MESSAGE,
  ANYCUBIC_QUALIFIED_WRITES,
  anycubicLanModel,
  anycubicUnqualifiedMessage,
  type AnycubicQualification,
} from '../anycubic/models.ts'
import {
  KOBRA_X_SIGNED_ACTIONS,
  openFixedKobraXControl,
} from '../kobra-x/control-driver.ts'
import {
  kobraXControls,
  kobraXResultWindowMs,
  type KobraXControlEvidence,
} from '../kobra-x/control-support.ts'
import { anycubicControls } from '../anycubic/control-support.ts'
import { readAnycubicPrinterBinding } from '../control/printer-binding.ts'
import { openFixedCrealityControl } from '../creality/control-driver.ts'
import { CREALITY_ACTIONS, CREALITY_CFS_ACTIONS } from '../creality/commands.ts'
import { readCrealityPrinterBinding } from '../control/printer-binding.ts'
import { openFixedBambuControl } from '../bambu/control-driver.ts'
import { openFixedSdcpControl } from '../sdcp/control-driver.ts'
import { resolveSdcpTarget } from '../sdcp/identity.ts'
import {
  SDCP_CONTROL_ACTIONS,
  SDCP_QUALIFIED_STARTS,
  sdcpModelKey,
  sdcpStartQualified,
  sdcpStartUnavailableMessage,
  type SdcpQualification,
} from '../sdcp/models.ts'
import type { SdcpVideo } from '../sdcp/video.ts'
import {
  readSdcpPrinterBinding,
  readPhrozenPrinterBinding,
} from '../control/printer-binding.ts'
import { openFixedPhrozenControl } from '../phrozen/control-driver.ts'
import {
  PHROZEN_CONTROL_ACTIONS,
  PHROZEN_QUALIFIED_WRITES,
  phrozenUnqualifiedMessage,
  phrozenWriteQualified,
  type PhrozenQualification,
} from '../phrozen/qualification.ts'
import { bambuControls } from '../bambu/control-support.ts'
import type { ExtendedControlAction } from '../../../farm-protocol/src/control-actions.ts'
import {
  detectMoonrakerComponents,
  detectMoonrakerMacroParams,
  detectMoonrakerObjects,
  moonrakerControls,
} from '../moonraker/control-support.ts'
import type { MacroParamMap } from '../moonraker/control-macros.ts'
import { consoleSupported } from '../moonraker/control-console.ts'
import { openFixedMoonrakerPause } from '../moonraker/pause-driver.ts'
import { isDeclaredSnapmakerU1 } from '../moonraker/u1-tools.ts'
import {
  SNAPMAKER_U1_MARKER,
  snapmakerU1Controls,
} from '../moonraker/u1-marker.ts'
import {
  readPrinterBinding,
  readBambuPrinterBinding,
  readKobraXPrinterBinding,
  type PrinterBinding,
} from '../control/printer-binding.ts'
import type {
  ControlObservation,
  PauseDriver,
  PreparedPauseDriver,
} from '../control/pause-dispatcher.ts'
import type { MoonrakerLimits } from '../config/moonraker.ts'
import { controlWithinLimits, type ControlLimits } from './control-limits.ts'

/**
 * Router surface. `controls` is the one source for what a printer advertises:
 * it lists exactly the actions `execute` will route for that binding.
 */
export interface ExtendedControlDriver extends PreparedPauseDriver {
  controls(binding: PrinterBinding): readonly ExtendedControlAction[]
  execute: NonNullable<PauseDriver['execute']>
  /**
   * Read-only Moonraker support detection (printer.objects.list). Until it
   * succeeds a Moonraker printer advertises its lifecycle actions only.
   */
  /** Parameters each macro reads, from the printer's own config. */
  macroParams?(binding: PrinterBinding): MacroParamMap | undefined
  detect(
    binding: PrinterBinding,
    signal?: AbortSignal,
  ): Promise<readonly ExtendedControlAction[]>
}

/** Trusted local composition. No command, endpoint or capability comes from the wire. */
type PrepareInput = Parameters<PreparedPauseDriver['prepare']>[0] & {
  observeRun?: (
    evidence: import('./api-job-lifecycle.ts').ApiRunEvidence,
  ) => void
}

export function createPauseDriverRouter(config: {
  kobraLinkFetch?: KobraLinkFetch
  connectKobraX?: NonNullable<
    Parameters<typeof openFixedKobraXControl>[0]['connect']
  >
  /**
   * What the Kobra X itself last reported (ACE, light, fan). When supplied, a
   * Kobra X advertises only the controls that evidence supports, and
   * `undefined` (nothing reported, or unreachable) leaves the accessory-free
   * ones. Absent, the router offers the driver's full signed list; production
   * composition always supplies it.
   */
  kobraXControlEvidence?(
    binding: PrinterBinding,
  ): KobraXControlEvidence | undefined
  allowedOrigins: readonly string[]
  limits: MoonrakerLimits
  clock: { monotonicNow(): number }
  /** Connector-side ceilings, enforced again here before any driver call. */
  controlLimits?: ControlLimits
  /**
   * Locally provisioned Bambu model. Naming it opts that printer into the
   * extended actions its model supports; nothing from the wire can.
   */
  bambuModel?(binding: PrinterBinding): string | undefined
  /** Local per-printer admin switch of the G-code console; absent means off. */
  gcodeConsole?(binding: PrinterBinding): boolean
  /**
   * Replaces the shipped SDCP start qualification list, which is empty. For
   * simulator tests; production composition never sets it.
   */
  sdcpQualifiedStarts?: readonly SdcpQualification[]
  /**
   * Replaces the shipped Phrozen write qualification list, which is empty. For
   * simulator tests; production composition never sets it.
   */
  phrozenQualifiedWrites?: readonly PhrozenQualification[] | undefined
  /**
   * Replaces the shipped Anycubic FDM write list, which is empty. For
   * simulator tests; production composition never sets it.
   */
  anycubicQualifiedWrites?: readonly AnycubicQualification[] | undefined
  /** Replaces the shipped HALOT write list, which is empty. Tests only. */
  halotQualifiedWrites?: readonly HalotQualification[] | undefined
  /** Open Photon resin sessions; the collection owns them. */
  photonResinSessions?: PhotonResinSessions | undefined
  /** Replaces the shipped resin write list, which is empty. Tests only. */
  photonResinQualifiedWrites?: readonly PhotonResinQualification[] | undefined
  /** SDCP camera stream state and qualification; absent means no video. */
  sdcpVideo?: SdcpVideo | undefined
  /**
   * Replaces the shipped Flashforge write qualification list, which is empty.
   * For simulator tests; production composition never sets it.
   */
  flashforgeQualifiedWrites?: readonly FlashforgeQualification[]
  observe(
    binding: PrinterBinding,
    observation: ControlObservation | null,
  ): boolean
}): Omit<ExtendedControlDriver, 'prepare'> & {
  prepare(input: PrepareInput): ReturnType<PreparedPauseDriver['prepare']>
} {
  type Attempt = {
    driver: Pick<
      ReturnType<typeof openFixedMoonrakerPause>,
      'prepare' | 'driver' | 'close'
    >
    detach(): void
  }
  const generations = new Map<PrinterBinding, number>()
  const attempts = new Map<PrinterBinding, Attempt>()
  const moonrakerObjects = new WeakMap<PrinterBinding, readonly string[]>()
  const moonrakerMacroParams = new WeakMap<PrinterBinding, MacroParamMap>()
  const sdcpFirmware = new WeakMap<PrinterBinding, string>()
  const sdcpQualified = config.sdcpQualifiedStarts ?? SDCP_QUALIFIED_STARTS
  const phrozenQualified =
    config.phrozenQualifiedWrites ?? PHROZEN_QUALIFIED_WRITES
  const flashforgeFirmware = new WeakMap<PrinterBinding, string>()
  const flashforgeQualified =
    config.flashforgeQualifiedWrites ?? FLASHFORGE_QUALIFIED_WRITES
  const anycubicFirmware = new WeakMap<PrinterBinding, string>()
  const anycubicQualified =
    config.anycubicQualifiedWrites ?? ANYCUBIC_QUALIFIED_WRITES
  // KobraLink bindings are read-only handles with no command mapping, so they
  // resolve to no binding here and advertise nothing.
  function controls(binding: PrinterBinding): readonly ExtendedControlAction[] {
    const mapping = readPrinterBinding(binding)
    if (!mapping) return []
    if (readKobraLinkPrinterBinding(binding)) return KOBRALINK_CONTROLS
    const flashforge = readFlashforgePrinterBinding(binding)
    if (flashforge) {
      // Every write waits for a qualified pair; unknown firmware is not one.
      const firmware = flashforgeFirmware.get(binding)
      return firmware !== undefined &&
        flashforgeWritesQualified(
          flashforge.expect.model,
          firmware,
          flashforgeQualified,
        )
        ? FLASHFORGE_CONTROLS[flashforge.expect.model]
        : []
    }
    const creality = readCrealityPrinterBinding(binding)
    if (creality)
      return creality.cfsFeed
        ? [...CREALITY_ACTIONS, ...CREALITY_CFS_ACTIONS]
        : CREALITY_ACTIONS
    const kobraX = readKobraXPrinterBinding(binding)
    if (kobraX) {
      const offered = config.kobraXControlEvidence
        ? kobraXControls(config.kobraXControlEvidence(binding))
        : KOBRA_X_SIGNED_ACTIONS
      // Printer-assigned command reports cannot prove these effects, and no
      // correlated accessory read-back is established for this firmware.
      return kobraX.reportIdentity === 'printer-assigned'
        ? offered.filter(
            (action) => action !== 'set_fan' && action !== 'set_light',
          )
        : offered
    }
    const halot = readHalotPrinterBinding(binding)
    if (halot)
      return halotControls(halot.expect.model, config.halotQualifiedWrites)
    const resin = readPhotonResinPrinterBinding(binding)
    if (resin) {
      // Stop only: qualified, and only while a current report names the job.
      const session = config.photonResinSessions?.get(resin.printerKey)
      return session &&
        photonResinWriteQualified(
          'print-stop',
          resin.model,
          config.photonResinQualifiedWrites,
        ) &&
        photonResinStatus(session.state(), Date.now()).stoppableJob
        ? ['cancel']
        : []
    }
    const sdcp = readSdcpPrinterBinding(binding)
    if (sdcp) {
      // Start is offered only for a qualified pair; unknown firmware is not one.
      const firmware = sdcpFirmware.get(binding)
      const lifecycle =
        firmware !== undefined &&
        sdcpStartQualified(sdcp.model, firmware, sdcpQualified)
          ? SDCP_CONTROL_ACTIONS
          : SDCP_CONTROL_ACTIONS.filter((action) => action !== 'start_print')
      // `power` switches the camera stream, only for a qualified pair.
      return firmware !== undefined &&
        config.sdcpVideo?.qualified(sdcp, firmware)
        ? [...lifecycle, 'power']
        : lifecycle
    }
    const phrozen = readPhrozenPrinterBinding(binding)
    if (phrozen)
      // The driver rechecks this pair against the printer's own identity.
      return phrozenWriteQualified(
        phrozen.expect.model,
        phrozen.expect.firmware,
        phrozenQualified,
      )
        ? PHROZEN_CONTROL_ACTIONS
        : []
    const anycubic = readAnycubicPrinterBinding(binding)
    if (anycubic)
      // Unknown firmware is not a qualified pair (`anycubic/models.ts`).
      return anycubicControls(
        anycubic.modelId,
        anycubicFirmware.get(binding),
        anycubicQualified,
      )
    const bambu = readBambuPrinterBinding(binding)
    if (bambu)
      return bambu.control
        ? bambuControls(
            config.bambuModel?.(binding) ?? bambu.model,
            config.gcodeConsole?.(binding) === true,
          )
        : []
    const objects = moonrakerObjects.get(binding)
    if (isDeclaredSnapmakerU1(mapping.printer_key))
      return Object.freeze(
        snapmakerU1Controls(objects).filter(
          (action) => action !== 'gcode' || config.gcodeConsole?.(binding),
        ),
      )
    const found = moonrakerControls(objects)
    return config.gcodeConsole?.(binding) && consoleSupported(objects)
      ? Object.freeze([...found, 'gcode' as const])
      : found
  }
  return Object.freeze({
    controls,
    startUnavailableMessage(binding: PrinterBinding) {
      const phrozen = readPhrozenPrinterBinding(binding)
      if (phrozen && !controls(binding).includes('start_print'))
        return phrozenUnqualifiedMessage(
          phrozen.expect.model,
          phrozen.expect.firmware,
        )
      const anycubic = readAnycubicPrinterBinding(binding)
      if (anycubic && anycubicLanModel(anycubic.modelId))
        return controls(binding).length
          ? ANYCUBIC_LAN_START_MESSAGE
          : anycubicUnqualifiedMessage(anycubic.modelId)
      if (readFlashforgePrinterBinding(binding) && !controls(binding).length)
        return flashforgeUnqualifiedMessage()
      if (readPhotonResinPrinterBinding(binding))
        return RESIN_LIBRARY_START_MESSAGE
      const halot = readHalotPrinterBinding(binding)
      if (halot)
        return controls(binding).length
          ? HALOT_START_MESSAGE
          : halotUnqualifiedMessage(halot.expect.model)
      const sdcp = readSdcpPrinterBinding(binding)
      if (sdcp && !controls(binding).includes('start_print'))
        return sdcpStartUnavailableMessage(
          sdcp.model,
          sdcpFirmware.get(binding),
        )
      return undefined
    },
    allowsExtendedResult(binding: PrinterBinding) {
      const mapping = readPrinterBinding(binding)
      return (
        !!mapping?.moonraker_origin &&
        isDeclaredSnapmakerU1(mapping.printer_key) &&
        moonrakerObjects.get(binding)?.includes(SNAPMAKER_U1_MARKER) === true
      )
    },
    resultWindowMs(binding: PrinterBinding, action: ExtendedControlAction) {
      if (readFlashforgePrinterBinding(binding))
        return action === 'load_filament'
          ? FLASHFORGE_LOAD_WINDOW_MS
          : undefined
      return readKobraXPrinterBinding(binding)
        ? kobraXResultWindowMs(action)
        : undefined
    },
    macros: (binding: PrinterBinding) =>
      advertisedMoonrakerMacros(moonrakerObjects.get(binding)),
    macroParams: (binding: PrinterBinding) => moonrakerMacroParams.get(binding),
    async detect(binding: PrinterBinding, signal?: AbortSignal) {
      const sdcp = readSdcpPrinterBinding(binding)
      // Firmware is only worth asking for when the model has a qualified pair.
      if (
        sdcp &&
        (sdcpQualified.some(
          (pair) => sdcpModelKey(pair.model) === sdcpModelKey(sdcp.model),
        ) ||
          config.sdcpVideo?.offered(sdcp))
      ) {
        sdcpFirmware.delete(binding)
        try {
          const target = await resolveSdcpTarget(sdcp, {
            ...(sdcp.discoveryPort ? { port: sdcp.discoveryPort } : {}),
            ...(signal ? { signal } : {}),
          })
          sdcpFirmware.set(binding, target.firmwareVersion)
        } catch {
          // A failed firmware read cannot establish start qualification.
        }
      }
      const anycubic = readAnycubicPrinterBinding(binding)
      // Startup reads require both a LAN model entry and a qualified pair.
      if (
        anycubic &&
        anycubicLanModel(anycubic.modelId) !== undefined &&
        anycubicQualified.some((pair) => pair.modelId === anycubic.modelId)
      ) {
        anycubicFirmware.delete(binding)
        try {
          anycubicFirmware.set(
            binding,
            await readAnycubicFirmware(binding, signal),
          )
        } catch {
          // A failed firmware read cannot establish write qualification.
        }
      }
      const flashforge = readFlashforgePrinterBinding(binding)
      // Firmware is only worth asking for when the model has a qualified pair.
      if (
        flashforge &&
        flashforgeQualified.some(
          (pair) => pair.model === flashforge.expect.model,
        )
      ) {
        flashforgeFirmware.delete(binding)
        try {
          const origin = new URL(flashforge.origin)
          const status = await createFlashforgeAdapter({
            host: origin.hostname,
            port: Number(origin.port),
            ...readFlashforgeCredentials(flashforge),
          }).readStatus(signal)
          if (status.model === flashforge.expect.model)
            flashforgeFirmware.set(binding, status.firmware)
        } catch {
          // A failed firmware read cannot establish write qualification.
        }
      }
      if (
        readPrinterBinding(binding) &&
        !flashforge &&
        !readKobraLinkPrinterBinding(binding) &&
        !readBambuPrinterBinding(binding) &&
        !readCrealityPrinterBinding(binding) &&
        !readKobraXPrinterBinding(binding) &&
        !readSdcpPrinterBinding(binding) &&
        !readPhrozenPrinterBinding(binding) &&
        !readPhotonResinPrinterBinding(binding) &&
        !readHalotPrinterBinding(binding) &&
        !readAnycubicPrinterBinding(binding)
      ) {
        const detect = {
          binding,
          allowedOrigins: config.allowedOrigins,
          limits: config.limits,
          signal: signal ?? new AbortController().signal,
        }
        const objects = await detectMoonrakerObjects(detect)
        moonrakerObjects.set(binding, objects)
        try {
          // Components such as the job queue are not Klipper objects.
          const markers = await detectMoonrakerComponents(detect)
          if (markers.length)
            moonrakerObjects.set(
              binding,
              Object.freeze([...objects, ...markers]),
            )
        } catch {
          // Unknown components stay unadvertised.
        }
        const macros = advertisedMoonrakerMacros(objects) ?? []
        if (macros.length)
          try {
            moonrakerMacroParams.set(
              binding,
              await detectMoonrakerMacroParams(detect, macros),
            )
          } catch {
            // Unknown parameters stay unknown: macros run without any.
          }
      }
      return controls(binding)
    },
    async prepare({ binding, signal, observeRun, guarded }: PrepareInput) {
      if (
        !readPrinterBinding(binding) ||
        (readBambuPrinterBinding(binding) !== null &&
          !readBambuPrinterBinding(binding)?.control) ||
        signal.aborted ||
        attempts.has(binding)
      )
        throw new Error('Pause attempt unavailable')
      const previous = generations.get(binding) ?? 0
      if (
        previous >= Number.MAX_SAFE_INTEGER ||
        (!generations.has(binding) && generations.size >= 1000)
      )
        throw new Error('Pause generation exhausted')
      const generation = previous + 1
      generations.set(binding, generation)
      let attempt: Attempt | undefined
      const owner = new AbortController()
      const abort = () => owner.abort()
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) owner.abort()
      let fixed: Pick<
        ReturnType<typeof openFixedMoonrakerPause>,
        'prepare' | 'driver' | 'close'
      >
      try {
        fixed = (
          readFlashforgePrinterBinding(binding)
            ? openFixedFlashforgeControl
            : readKobraLinkPrinterBinding(binding)
              ? openFixedKobraLinkControl
              : readKobraXPrinterBinding(binding)
                ? openFixedKobraXControl
                : readAnycubicPrinterBinding(binding)
                  ? openFixedAnycubicControl
                  : readPhrozenPrinterBinding(binding)
                    ? openFixedPhrozenControl
                    : readPhotonResinPrinterBinding(binding)
                      ? openFixedPhotonResinControl
                      : readHalotPrinterBinding(binding)
                        ? openFixedHalotControl
                        : readSdcpPrinterBinding(binding)
                          ? openFixedSdcpControl
                          : readCrealityPrinterBinding(binding)
                            ? openFixedCrealityControl
                            : readBambuPrinterBinding(binding)
                              ? openFixedBambuControl
                              : openFixedMoonrakerPause
        )({
          binding,
          guarded: guarded === true,
          fetch: config.kobraLinkFetch,
          ...(config.connectKobraX ? { connect: config.connectKobraX } : {}),
          allowedOrigins: config.allowedOrigins,
          limits: config.limits,
          connectionGeneration: generation,
          objects: moonrakerObjects.get(binding),
          qualifiedStarts: config.sdcpQualifiedStarts,
          phrozenQualifiedWrites: config.phrozenQualifiedWrites,
          halotQualifiedWrites: config.halotQualifiedWrites,
          anycubicQualifiedWrites: config.anycubicQualifiedWrites,
          photonResinSessions: config.photonResinSessions,
          photonResinQualifiedWrites: config.photonResinQualifiedWrites,
          video: config.sdcpVideo,
          qualifiedWrites: config.flashforgeQualifiedWrites,
          gcodeConsole: config.gcodeConsole?.(binding) === true,
          clock: config.clock,
          observeRun,
          signal: owner.signal,
          publish(observation) {
            if (
              attempt &&
              attempts.get(binding) === attempt &&
              generations.get(binding) === generation
            )
              config.observe(binding, observation)
          },
        })
      } catch (error) {
        signal.removeEventListener('abort', abort)
        throw error
      }
      attempt = {
        driver: fixed,
        detach: () => signal.removeEventListener('abort', abort),
      }
      attempts.set(binding, attempt)
      await fixed.prepare()
      if (
        signal.aborted ||
        attempts.get(binding) !== attempt ||
        !readPrinterBinding(binding)
      )
        throw new Error('Pause attempt retired')
      return { connectionGeneration: generation }
    },
    guardedExecute(action, args, input) {
      const attempt = attempts.get(input.binding)
      if (!attempt)
        return Promise.reject(new Error('No prepared pause attempt'))
      const execute = attempt.driver.driver.guardedExecute
      const advertised = controls(input.binding).includes(action) && !!execute
      if (
        !advertised ||
        !controlWithinLimits(action, args, config.controlLimits)
      )
        return Promise.reject(
          new DriverRefusalError(
            advertised ? 'invalid-command' : 'unsupported-action',
            'Control action unavailable',
          ),
        )
      // Preserve the family's prepared synchronous handoff and transport ownership.
      return execute!.call(attempt.driver.driver, action, args, input)
    },
    guardedPauseOnce(input) {
      const attempt = attempts.get(input.binding)
      if (!attempt)
        return Promise.reject(new Error('No prepared pause attempt'))
      const pause = attempt.driver.driver.guardedPauseOnce
      const action = input.action ?? 'pause'
      const advertised = controls(input.binding).includes(action) && !!pause
      if (
        !advertised ||
        !controlWithinLimits(action, input.args ?? {}, config.controlLimits)
      )
        return Promise.reject(
          new DriverRefusalError(
            advertised ? 'invalid-command' : 'unsupported-action',
            'Control action unavailable',
          ),
        )
      return pause!.call(attempt.driver.driver, input)
    },
    execute(
      action: ExtendedControlAction,
      args: Record<string, unknown>,
      input: Parameters<NonNullable<PauseDriver['execute']>>[2],
    ) {
      const attempt = attempts.get(input.binding)
      if (!attempt)
        return Promise.reject(new Error('No prepared pause attempt'))
      // Both checks precede the driver, so a refusal can never reach a printer.
      const advertised =
        controls(input.binding).includes(action) &&
        !!attempt.driver.driver.execute
      if (
        !advertised ||
        !controlWithinLimits(action, args, config.controlLimits)
      ) {
        const resin =
          !advertised && readPhotonResinPrinterBinding(input.binding)
        return Promise.reject(
          resin
            ? photonResinRefusalError(
                action,
                photonResinWriteQualified(
                  'print-stop',
                  resin.model,
                  config.photonResinQualifiedWrites,
                ),
              )
            : new DriverRefusalError(
                advertised ? 'invalid-command' : 'unsupported-action',
                'Control action unavailable',
              ),
        )
      }
      return attempt.driver.driver.execute!(action, args, input)
    },
    pauseOnce(input: Parameters<PreparedPauseDriver['pauseOnce']>[0]) {
      const attempt = attempts.get(input.binding)
      if (!attempt)
        return Promise.reject(new Error('No prepared pause attempt'))
      return attempt.driver.driver.pauseOnce(input)
    },
    waitForPaused(input: Parameters<PreparedPauseDriver['waitForPaused']>[0]) {
      const attempt = attempts.get(input.binding)
      if (!attempt)
        return Promise.reject(new Error('No prepared pause attempt'))
      return attempt.driver.driver.waitForPaused(input).then((observation) => {
        attempt.detach()
        return observation
      })
    },
    async closeAttempt(binding: PrinterBinding) {
      const attempt = attempts.get(binding)
      if (!attempt) return
      await attempt.driver.close()
      attempt.detach()
      if (attempts.get(binding) === attempt) attempts.delete(binding)
    },
  })
}
