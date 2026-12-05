import {
  EXPANDED_INVENTORY_SIGNALLING_PROTOCOL,
  decodeNegotiatedSignallingServerFrame,
  ExpandedInventoryClientControl,
  type ExpandedInventoryServerControl,
  type ExpandedInventoryNegotiationState,
} from '../../../farm-protocol/src/expanded-inventory-negotiation.ts'
export type ReadonlyInventoryAdapter = Readonly<{
  onControl(control: ExpandedInventoryServerControl): void
}>

/** Inventory controls from the negotiated socket and its bounded proof sender. */
export type ConnectorInventoryAdapter = Readonly<{
  onControl(
    control: ExpandedInventoryServerControl,
    sendProof: (
      frame: Extract<
        ExpandedInventoryClientControl,
        {
          t: 'connector.inventory-service-proof'
        }
      >,
    ) => void,
  ): void | Promise<void>
}>
export type SignallingSocketAttempt = Readonly<{ protocol: string }>
export const LEGACY_SIGNALLING_PROTOCOL = 'open3dfarm.signalling.v1'
import {
  decodeSignallingServerFrame,
  encodeSignallingClientFrame,
  MAX_SIGNALLING_SOCKET_BYTES,
  type SignallingServerFrame,
  type SignallingClientFrame,
} from '../../../farm-protocol/src/signalling-socket.ts'
import {
  decodePauseSignallingServerFrame,
  encodePauseSignallingClientFrame,
  MAX_PAUSE_SIGNALLING_WIRE_BYTES,
  type PauseSignallingServerFrame,
  type PauseSignallingClientFrame,
} from '../../../farm-protocol/src/pause-signalling.ts'
import { BoundedReceive } from './bounded-receive.ts'
export type SocketPort = {
  selectedProtocol?(): string
  isOpen(): boolean
  bufferedBytes(): number
  send(wire: string, done: (error?: Error) => void): void
  bind(handlers: {
    open(): void
    message(raw: unknown): void
    error(): void
    close(): void
  }): () => void
  close(): void
  /** Optional evidence of an observed underlying socket close event. */
  waitClosed?(): Promise<void>
}
export type ChannelClock = { now(): number; wallNow(): number }
type ChannelOptions<ServerFrame> = {
  onFrame: (frame: ServerFrame) => Promise<void>
  onOpen: () => void | Promise<void>
  onTerminal: (reason: string) => void
  clock?: ChannelClock
  inventory?: Readonly<{
    adapter: ConnectorInventoryAdapter
    transportId(): string | undefined
  }>
}
export const CLIENT_WRITE_LIMIT = 32768
/** Application-owned queues only. These caps do not bound native/socket RSS. */
class ClientChannel<ClientFrame, ServerFrame> {
  #inventoryState: ExpandedInventoryNegotiationState = 'unsupported'
  #inventorySelected = false
  #codec: Readonly<{
    decode(wire: unknown): ServerFrame
    encode(frame: ClientFrame): string
    maxBytes: number
  }>
  #options: Readonly<ChannelOptions<ServerFrame>>
  #clock: ChannelClock
  #queue: BoundedReceive
  #port: SocketPort | undefined
  #unbind: (() => void) | undefined
  #terminal: string | undefined
  #connected = false
  #opened = false
  #authDeadline: number | undefined
  #lifetimeDeadline: number
  #timer: ReturnType<typeof setTimeout> | undefined
  #pendingWrites = 0
  #writeBytes = 0
  #sent = 0
  #closed: Promise<void>
  #resolveClosed: () => void = () => {}
  #factorySettlement: Promise<void> = Promise.resolve()
  #openSettlement: Promise<void> = Promise.resolve()
  #receiveWork = new Set<Promise<void>>()
  #ports = new Set<SocketPort>()
  #closeRequested = new WeakSet<SocketPort>()
  #closeFailed = false
  #disposal: Promise<void> | undefined
  constructor(
    options: ChannelOptions<ServerFrame>,
    codec: Readonly<{
      decode(wire: unknown): ServerFrame
      encode(frame: ClientFrame): string
      maxBytes: number
    }>,
  ) {
    this.#codec = codec
    this.#options = Object.freeze({ ...options })
    this.#clock = options.clock ?? {
      now: () => performance.now(),
      wallNow: () => Date.now(),
    }
    const now = this.#clock.now()
    if (!Number.isFinite(now)) throw Error('Invalid client clock')
    this.#authDeadline = now + 8000
    this.#lifetimeDeadline = now + 30000
    this.#closed = new Promise((resolve) => {
      this.#resolveClosed = resolve
    })
    this.#queue = new BoundedReceive({
      limits: {
        frameBytes: this.#codec.maxBytes,
        pendingFrames: 4,
        retainedBytes: 32768,
        totalFrames: 512,
      },
      byteAccounting: 'utf8',
      paused: false,
      reject: () => this.close('receive-capacity'),
      process: async (raw) => {
        if (!this.current()) return
        try {
          let frame: ServerFrame
          try {
            frame = this.#codec.decode(raw)
          } catch (error) {
            if (!this.#inventorySelected || !this.#options.inventory)
              throw error
            const control = decodeNegotiatedSignallingServerFrame(raw)
            if (
              control.t !== 'rtc.inventory-support' &&
              control.t !== 'rtc.inventory-unavailable' &&
              control.t !== 'connector.inventory-service-challenge' &&
              control.t !== 'connector.inventory-role-observation' &&
              control.t !== 'browser.inventory-role-observation'
            )
              throw error
            if (control.transport_id !== this.#options.inventory.transportId())
              throw Error('Inventory transport mismatch')
            if (this.#inventoryState === 'unavailable')
              throw Error('Inventory unavailable')
            if (control.t === 'rtc.inventory-support') {
              if (this.#inventoryState !== 'unsupported')
                throw Error('Duplicate inventory support')
              this.#inventoryState = 'support-known'
            } else if (this.#inventoryState !== 'support-known') {
              throw Error('Inventory support required')
            }
            if (control.t === 'rtc.inventory-unavailable')
              this.#inventoryState = 'unavailable'
            await this.#options.inventory.adapter.onControl(
              Object.freeze(control),
              (frame) => {
                if (frame.t !== 'connector.inventory-service-proof')
                  throw Error('Connector inventory proof required')
                this.sendInventory(frame)
              },
            )
            return
          }
          await this.#options.onFrame(frame)
        } catch {
          this.close('invalid-server-frame')
        }
        this.current()
      },
    })
    this.schedule()
  }
  now() {
    return this.#clock.now()
  }
  wallNow() {
    return this.#clock.wallNow()
  }
  current() {
    if (this.#terminal) return false
    const now = this.#clock.now()
    if (
      !Number.isFinite(now) ||
      now >= this.#lifetimeDeadline ||
      (this.#authDeadline !== undefined && now >= this.#authDeadline)
    ) {
      this.close('deadline')
      return false
    }
    return true
  }
  deadlines() {
    return {
      authDeadline: this.#authDeadline,
      lifetimeDeadline: this.#lifetimeDeadline,
    }
  }
  private schedule() {
    clearTimeout(this.#timer)
    if (this.#terminal) return
    this.#timer = setTimeout(
      () => this.close('deadline'),
      Math.max(
        0,
        Math.min(this.#authDeadline ?? Infinity, this.#lifetimeDeadline) -
          this.#clock.now(),
      ),
    )
  }
  completeAdmission() {
    if (!this.current()) return
    this.#authDeadline = undefined
    this.schedule()
  }
  beginContext(expiresAt: number) {
    if (!this.current()) return
    const remaining = expiresAt - this.#clock.wallNow()
    if (!Number.isSafeInteger(expiresAt) || remaining <= 0) {
      this.close('context-expired')
      return
    }
    this.#authDeadline = Math.min(
      this.#authDeadline ?? Infinity,
      this.#clock.now() + 8000,
      this.#clock.now() + remaining,
      this.#lifetimeDeadline,
    )
    this.schedule()
  }
  capLease(lease: { issued_at: number; expires_at: number }) {
    if (!this.current()) return
    const wall = this.#clock.wallNow()
    if (
      !Number.isSafeInteger(lease.issued_at) ||
      !Number.isSafeInteger(lease.expires_at) ||
      wall < lease.issued_at ||
      wall >= lease.expires_at ||
      lease.expires_at - lease.issued_at > 30000
    ) {
      this.close('lease-expired')
      return
    }
    this.#lifetimeDeadline = Math.min(
      this.#lifetimeDeadline,
      this.#clock.now() + lease.expires_at - wall,
    )
    this.schedule()
  }
  connect(
    factory: (
      attempt: SignallingSocketAttempt,
    ) => SocketPort | Promise<SocketPort>,
  ) {
    if (this.#connected || !this.current()) return
    this.#connected = true
    this.connectAttempt(factory, !!this.#options.inventory)
  }
  private connectAttempt(
    factory: (
      attempt: SignallingSocketAttempt,
    ) => SocketPort | Promise<SocketPort>,
    expanded: boolean,
    validateProtocol = expanded,
  ) {
    const protocol = expanded
      ? EXPANDED_INVENTORY_SIGNALLING_PROTOCOL
      : LEGACY_SIGNALLING_PROTOCOL
    let attemptedFallback = false
    const fallback = async () => {
      if (attemptedFallback) return true
      if (!expanded || this.#opened || !this.current()) return false
      attemptedFallback = true
      this.#unbind?.()
      this.#unbind = undefined
      const previous = this.#port
      this.#port = undefined
      if (previous) {
        this.requestPortClose(previous)
        if (this.#closeFailed || !previous.waitClosed) {
          this.close('fallback-disposal')
          return true
        }
        await Promise.race([previous.waitClosed(), this.#closed])
      }
      if (this.current()) this.connectAttempt(factory, false, true)
      return true
    }
    const fail = (reason: string) => {
      if (!expanded || this.#opened) {
        this.close(reason)
        return
      }
      void fallback()
        .then((handled) => {
          if (!handled) this.close(reason)
        })
        .catch(() => this.close('fallback-disposal'))
    }
    const loading = Promise.resolve()
      .then(() => factory(Object.freeze({ protocol })))
      .then((port) => {
        if (this.#ports.has(port)) throw Error('Socket reused across attempts')
        this.#ports.add(port)
        if (!this.current()) {
          this.requestPortClose(port)
          return undefined
        }
        return port
      })
    this.#factorySettlement = Promise.all([
      this.#factorySettlement,
      loading.catch(() => {}),
    ]).then(() => {})
    void (async () => {
      try {
        const port = await Promise.race([
          loading,
          this.#closed.then(() => undefined),
        ])
        if (!port) return
        if (!this.current()) {
          this.requestPortClose(port)
          return
        }
        this.#port = port
        this.#unbind = port.bind({
          open: () => {
            if (this.#port !== port || this.#opened || !this.current()) return
            if (
              (validateProtocol || port.selectedProtocol) &&
              port.selectedProtocol?.() !== protocol
            ) {
              fail('socket-protocol')
              return
            }
            this.#inventorySelected = expanded
            this.#opened = true
            this.#openSettlement = Promise.resolve()
              .then(() => {
                if (this.current()) return this.#options.onOpen()
              })
              .catch(() => this.close('open-failed'))
          },
          message: (raw) => {
            if (this.#port !== port || this.#terminal) return
            if (!this.#opened) {
              this.close('unexpected-server-frame')
              return
            }
            if (!this.#terminal) {
              const work = this.#queue.receive(raw)
              this.#receiveWork.add(work)
              void work
                .finally(() => this.#receiveWork.delete(work))
                .catch(() => {})
            }
          },
          error: () => {
            if (this.#port !== port) return
            fail('socket-error')
          },
          close: () => {
            if (this.#port !== port) return
            fail('socket-closed')
          },
        })
      } catch {
        fail('socket-start')
      }
    })()
  }
  private requestPortClose(port: SocketPort) {
    if (this.#closeRequested.has(port)) return
    this.#closeRequested.add(port)
    try {
      port.close()
    } catch {
      this.#closeFailed = true
    }
  }
  /** Confirms factory settlement and observed socket closure, not native RTC teardown. */
  dispose(timeoutMs: number): Promise<void> {
    if (this.#disposal) return this.#disposal
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10000)
      return Promise.reject(Error('Invalid disposal timeout'))
    const deadline = performance.now() + timeoutMs
    this.#disposal = Promise.resolve().then(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          (async () => {
            await this.#factorySettlement
            if (this.#closeFailed) throw Error('Socket close request failed')
            for (const port of this.#ports) {
              if (!port.waitClosed)
                throw Error('Socket close observation unavailable')
              await port.waitClosed()
            }
            await this.#openSettlement
            await Promise.all(this.#receiveWork)
          })(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(Error('Socket disposal timed out')),
              Math.max(0, deadline - performance.now()),
            )
          }),
        ])
        if (performance.now() >= deadline)
          throw Error('Socket disposal timed out')
      } finally {
        clearTimeout(timer)
      }
    })
    this.close('disposed')
    return this.#disposal
  }
  sendInventory(input: ExpandedInventoryClientControl) {
    const frame = ExpandedInventoryClientControl.parse(structuredClone(input))
    if (
      !this.current() ||
      !this.#inventorySelected ||
      this.#inventoryState !== 'support-known' ||
      frame.transport_id !== this.#options.inventory?.transportId()
    )
      throw Error('Inventory support required')
    this.write(JSON.stringify(frame))
  }
  send(frame: ClientFrame) {
    if (!this.current()) throw Error('Client terminal')
    try {
      this.write(this.#codec.encode(frame))
    } catch {
      this.close('send-failed')
      throw Error('Signalling send failed')
    }
  }
  private write(wire: string) {
    if (!this.current()) throw Error('Client terminal')
    try {
      const charge = new TextEncoder().encode(wire).byteLength + 14
      const buffered = this.#port?.bufferedBytes()
      if (
        !this.#port?.isOpen() ||
        buffered === undefined ||
        !Number.isFinite(buffered) ||
        buffered < 0 ||
        buffered + charge > CLIENT_WRITE_LIMIT ||
        this.#writeBytes + charge > CLIENT_WRITE_LIMIT ||
        this.#pendingWrites === 4 ||
        this.#sent === 512
      )
        throw Error('Write capacity')
      this.#pendingWrites++
      this.#writeBytes += charge
      this.#sent++
      let pending = true
      this.#port.send(wire, (error) => {
        if (!pending) return
        pending = false
        if (this.#terminal) return
        this.#pendingWrites--
        this.#writeBytes -= charge
        if (error) this.close('socket-write')
      })
    } catch {
      this.close('send-failed')
      throw Error('Signalling send failed')
    }
  }
  close(reason = 'closed') {
    if (this.#terminal) return
    this.#terminal = reason.slice(0, 64) || 'closed'
    clearTimeout(this.#timer)
    this.#resolveClosed()
    this.#queue.close()
    this.#pendingWrites = 0
    this.#writeBytes = 0
    try {
      this.#unbind?.()
    } catch {}
    try {
      this.#options.onTerminal(this.#terminal)
    } catch {
      // Cleanup remains unconditional if an owner notification throws.
    } finally {
      try {
        if (this.#port) this.requestPortClose(this.#port)
      } catch {}
    }
  }
  snapshot() {
    return {
      state: this.#terminal ? 'readonly' : 'pending',
      reason: this.#terminal,
      sent: this.#sent,
      pendingWrites: this.#pendingWrites,
      writeBytes: this.#writeBytes,
      work: this.#queue.snapshot(),
      ...this.deadlines(),
    }
  }
}

/** Maintained read-only domain remains the default public channel. */
export class SignallingClientChannel extends ClientChannel<
  SignallingClientFrame,
  SignallingServerFrame
> {
  constructor(options: ChannelOptions<SignallingServerFrame>) {
    super(options, {
      decode: decodeSignallingServerFrame,
      encode: encodeSignallingClientFrame,
      maxBytes: MAX_SIGNALLING_SOCKET_BYTES,
    })
  }
}
/** Separate strict pause domain with the identical resource and lifecycle machinery. */
export class PauseSignallingClientChannel extends ClientChannel<
  PauseSignallingClientFrame,
  PauseSignallingServerFrame
> {
  constructor(
    options: Omit<ChannelOptions<PauseSignallingServerFrame>, 'inventory'>,
  ) {
    super(options, {
      decode: decodePauseSignallingServerFrame,
      encode: encodePauseSignallingClientFrame,
      maxBytes: MAX_PAUSE_SIGNALLING_WIRE_BYTES,
    })
  }
}
