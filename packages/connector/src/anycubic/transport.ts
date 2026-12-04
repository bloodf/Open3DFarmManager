import { MqttClient } from 'mqtt'
import {
  anycubicTlsTrustError,
  connectAnycubicTls,
  type AnycubicPairingRequired,
  type PinMismatch,
} from './tls-trust.ts'
// GPL-3.0-only helper ported from bloodf/kobracontrol (see its header).
import {
  KOBRA_POLL_EVERY_MS,
  kobraCountRefusal,
  kobraDelayAfterSession,
  kobraNextRetryDelay,
  kobraPollQueries,
  kobraReadRequest,
} from './orca-connection-policy.ts'
import { anycubicLanModel } from './models.ts'

export interface AnycubicLanClientOptions {
  host: string
  port: number
  serial: string
  credentials: { username: string; password: string }
  caPem?: string
  certPem?: string
  keyPem?: string
  pinSha256?: string
  limits: {
    maxFrameBytes: number
    connectTimeoutMs: number
    maxInflight: number
    reconnectDelayMs: number
    maxReconnects: number
  }
  signal: AbortSignal
  onReport: (payload: Buffer) => void
  onConnection: (state: 'connected' | 'disconnected' | 'closed') => void
  onTrustError?: (error: PinMismatch | AnycubicPairingRequired) => void
}

export interface AnycubicLanClient {
  done: Promise<void>
  close: () => Promise<void>
  /**
   * Operator retry after a one-client hold or during a backoff wait. Optional
   * so injected fake transports without a reconnect loop still fit.
   */
  retry?: () => boolean
  /** True while a one-client printer is held by another app. */
  held?: () => boolean
}

export function createAnycubicLanClient(
  options: AnycubicLanClientOptions,
): AnycubicLanClient {
  const {
    host,
    port,
    serial,
    credentials,
    limits,
    signal,
    onReport,
    onConnection,
  } = options
  if (
    !host ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^[A-Za-z0-9_/-]{1,128}$/.test(serial) ||
    !credentials.username ||
    !credentials.password ||
    Object.values(limits).some(
      (value) => !Number.isSafeInteger(value) || value < 0,
    ) ||
    limits.maxFrameBytes < 2 ||
    limits.maxFrameBytes > 1048576 ||
    limits.connectTimeoutMs < 1 ||
    limits.connectTimeoutMs > 60000 ||
    limits.maxInflight < 1 ||
    limits.maxInflight > 128 ||
    limits.reconnectDelayMs < 1 ||
    limits.reconnectDelayMs > 60000 ||
    limits.maxReconnects > 100 ||
    (options.pinSha256 !== undefined &&
      !/^[a-fA-F0-9]{64}$/.test(options.pinSha256))
  )
    throw new Error('Invalid Anycubic transport options')
  const topic = `anycubic/anycubicCloud/v1/printer/public/${serial}/+/report`
  function matches(value: string) {
    const prefix = `anycubic/anycubicCloud/v1/printer/public/${serial}/`
    return (
      value.startsWith(prefix) &&
      /^[A-Za-z]+\/report$/.test(value.slice(prefix.length))
    )
  }
  const modelId = serial.split('/')[0]!
  // `models.ts` models answer on the `web` topic their reference validated;
  // the slicer-topic poll stays off for them and their reports stay pushed.
  const polls = anycubicLanModel(modelId) === undefined
  let stopped = false
  let retries = 0
  let inflight = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  // Reconnect pacing: the delay grows after each failed attempt and starts
  // again only after a stable session or an operator retry.
  let delay = limits.reconnectDelayMs
  let openedAt: number | undefined
  let refusals = 0
  let held = false
  let settle: () => void = () => {}
  const done = new Promise<void>((resolve) => {
    settle = resolve
  })
  const client = new MqttClient(
    () => {
      let remaining = 0
      let multiplier = 1
      let body = 0
      let header = true
      inflight = 0
      const socket = connectAnycubicTls(
        {
          host,
          port,
          ...(options.caPem !== undefined ? { ca: options.caPem } : {}),
          ...(options.certPem && options.keyPem
            ? { cert: options.certPem, key: options.keyPem }
            : {}),
          minVersion: 'TLSv1.2',
        },
        options.pinSha256?.toLowerCase(),
      )
      socket.prependListener('data', (chunk: Buffer) => {
        for (const byte of chunk) {
          if (body > 0) {
            body--
            continue
          }
          if (header) {
            header = false
            remaining = 0
            multiplier = 1
            continue
          }
          remaining += (byte & 127) * multiplier
          if (remaining + 5 > limits.maxFrameBytes || multiplier > 2097152) {
            socket.destroy()
            return
          }
          if (byte & 128) multiplier *= 128
          else {
            body = remaining
            header = true
          }
        }
      })
      return socket
    },
    {
      manualConnect: true,
      protocolVersion: 4,
      username: credentials.username,
      password: credentials.password,
      connectTimeout: limits.connectTimeoutMs,
      reconnectPeriod: 0,
      clean: true,
      resubscribe: false,
      queueQoSZero: false,
    },
  )
  function close() {
    if (stopped) return done
    stopped = true
    clearTimeout(timer)
    clearInterval(poll)
    timer = poll = undefined
    held = false
    signal.removeEventListener('abort', close)
    client.end(true, {}, () => {
      try {
        onConnection('closed')
      } finally {
        settle()
      }
    })
    return done
  }
  client.on('error', (error: Error & { code?: string | number }) => {
    const trustError = anycubicTlsTrustError(error)
    if (!trustError) return
    void close()
    options.onTrustError?.(trustError)
  })
  client.on('connect', () => {
    client.subscribe(topic, { qos: 0 }, (error, grants) => {
      if (
        error ||
        !grants?.length ||
        grants.some((grant) => grant.qos === 128)
      ) {
        void close()
        return
      }
      if (stopped) return
      retries = 0
      refusals = 0
      openedAt = performance.now()
      try {
        onConnection('connected')
      } catch {
        void close()
        return
      }
      // Read-only snapshot, then read-only polls. Nothing else is published.
      if (!polls) return
      ask(true)
      clearInterval(poll)
      poll = setInterval(() => ask(false), KOBRA_POLL_EVERY_MS)
    })
  })
  function ask(initial: boolean) {
    if (stopped || !client.connected) return
    // The print state lives in the report decoder, not here, so the periodic
    // poll leaves out print/query; the login snapshot still asks it.
    for (const query of kobraPollQueries(initial, false)) {
      const request = kobraReadRequest(serial, query)
      // QoS 0 and fire-and-forget: a lost read is simply asked again at the
      // next poll, never retried.
      client.publish(request.topic, request.payload, { qos: 0, retain: false })
    }
  }
  client.on('packetreceive', (packet) => {
    if (
      packet.cmd === 'publish' &&
      (!matches(packet.topic) || ++inflight > limits.maxInflight)
    )
      void close()
  })
  client.on('message', (receivedTopic, payload) => {
    inflight = Math.max(0, inflight - 1)
    if (stopped || !matches(receivedTopic)) return
    try {
      onReport(payload)
    } catch {
      void close()
    }
  })
  client.on('close', () => {
    clearInterval(poll)
    poll = undefined
    if (stopped) return
    try {
      onConnection('disconnected')
    } catch {
      void close()
      return
    }
    if (openedAt !== undefined) {
      delay = kobraDelayAfterSession(
        openedAt,
        performance.now(),
        delay,
        limits.reconnectDelayMs,
      )
      openedAt = undefined
    } else {
      const counted = kobraCountRefusal(modelId, refusals)
      refusals = counted.refusals
      if (counted.held) {
        // Another app holds this one-client printer: wait for retry().
        held = true
        return
      }
    }
    if (retries++ >= limits.maxReconnects) {
      void close()
      return
    }
    schedule(delay)
    delay = kobraNextRetryDelay(delay)
  })
  function schedule(ms: number) {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      if (!stopped) client.reconnect()
    }, ms)
  }
  /**
   * Operator retry: ends a hold or a pending backoff wait and connects again
   * at once, with the delay started over. Reads only; it never resends a
   * command. Returns false when nothing was waiting.
   */
  function retry() {
    if (stopped || (!held && timer === undefined)) return false
    held = false
    refusals = 0
    retries = 0
    delay = limits.reconnectDelayMs
    schedule(0)
    return true
  }
  signal.addEventListener('abort', close, { once: true })
  if (signal.aborted) void close()
  else client.connect()
  return { done, close, retry, held: () => held }
}
