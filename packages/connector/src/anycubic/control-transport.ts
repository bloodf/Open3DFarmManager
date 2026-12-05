import type { buildAnycubicCommand } from './commands.ts'
import type { Duplex } from 'node:stream'
import { MqttClient } from 'mqtt'
import { connectAnycubicTls } from './tls-trust.ts'

export interface AnycubicControlTransportOptions {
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
  onReport: (payload: Buffer, topic: string) => void
  onConnection: (state: 'connected' | 'disconnected' | 'closed') => void
}

export function createAnycubicControlTransport(
  options: AnycubicControlTransportOptions,
  connectMqttStream: (
    ...args: Parameters<typeof connectAnycubicTls>
  ) => Duplex = connectAnycubicTls,
) {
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
  let stopped = false
  let subscribed = false
  let started = false
  let retries = 0
  let inflight = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let socketClosed: Promise<void> | undefined
  const pending = new Set<Promise<unknown>>()
  const closed = Promise.withResolvers<void>()
  // Keep the rejection on the shared barrier when an event starts close.
  void closed.promise.catch(() => {})
  function retain<T>(work: Promise<T>): Promise<T> {
    pending.add(work)
    const release = () => pending.delete(work)
    void work.then(release, release)
    return work
  }
  const client = new MqttClient(
    () => {
      let remaining = 0
      let multiplier = 1
      let body = 0
      let header = true
      inflight = 0
      // A client certificate stays held until the peer passes the CA and pin
      // checks, which needs TLS 1.3 (see `connectAnycubicTls`).
      const holdClientIdentity = !!(options.certPem && options.keyPem)
      const tlsOptions = {
        host,
        port,
        ca: options.caPem,
        ...(holdClientIdentity
          ? { cert: options.certPem, key: options.keyPem }
          : {}),
        minVersion: holdClientIdentity
          ? ('TLSv1.3' as const)
          : ('TLSv1.2' as const),
      }
      // Every model, Kobra 3 (20024) included: a configured CA and pin are
      // both checked, and nothing is written before they pass.
      const socket = connectMqttStream(
        tlsOptions,
        options.pinSha256?.toLowerCase(),
        { holdClientIdentity },
      )
      socketClosed = new Promise<void>((resolve) => {
        socket.once('close', resolve)
      })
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
    if (stopped) return closed.promise
    stopped = true
    subscribed = false
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    const ended = new Promise<void>((resolve, reject) => {
      if (!started) {
        resolve()
        return
      }
      client.end(true, {}, (error) => {
        if (error) reject(error)
        else resolve()
      })
    })
    // MQTT may report end before stream close when it was not connected.
    void Promise.allSettled([ended, socketClosed, ...pending])
      .then(([end]) => {
        if (end.status === 'rejected') throw end.reason
        onConnection('closed')
      })
      .then(closed.resolve, closed.reject)
    return closed.promise
  }
  function abort() {
    void close()
  }
  client.on('error', () => {
    /* Connection errors are handled by close/retry without exposing credentials. */
  })
  client.on('connect', () => {
    if (stopped) return
    const subscription = Promise.withResolvers<void>()
    const stream = client.stream
    let active = true
    const cancel = () => {
      // A closed stream cannot send this subscription. Invalidate its local
      // continuation as well, so a discarded or late SUBACK cannot retain work
      // or announce a connection belonging to the old stream.
      active = false
      subscription.resolve()
    }
    stream.once('close', cancel)
    retain(subscription.promise)
    client.subscribe(topic, { qos: 0 }, (error, grants) => {
      if (!active) return
      active = false
      stream.removeListener('close', cancel)
      subscription.resolve()
      if (stopped) return
      if (
        error ||
        !grants?.length ||
        grants.some((grant) => grant.qos === 128)
      ) {
        void close()
        return
      }
      subscribed = true
      retries = 0
      try {
        onConnection('connected')
      } catch {
        void close()
      }
    })
  })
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
      onReport(payload, receivedTopic)
    } catch {
      void close()
    }
  })
  client.on('close', () => {
    subscribed = false
    if (stopped) return
    try {
      onConnection('disconnected')
    } catch {
      void close()
      return
    }
    if (retries++ >= limits.maxReconnects) {
      void close()
      return
    }
    timer = setTimeout(() => {
      if (!stopped) client.reconnect()
    }, limits.reconnectDelayMs)
  })
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  else {
    started = true
    client.connect()
  }
  const unavailable = (cause?: unknown) =>
    new Error('Anycubic request unavailable', { cause })
  function requestAvailable(payload: string, maxBytes: number) {
    return (
      !stopped &&
      client.connected &&
      pending.size < limits.maxInflight &&
      Buffer.byteLength(payload) <= maxBytes
    )
  }
  function write(topic: string, payload: string): Promise<void> {
    const result = Promise.withResolvers<void>()
    const stream = client.stream
    let settled = false
    const finish = (error?: Error | null) => {
      if (settled) return
      settled = true
      stream.removeListener('close', discard)
      if (error) result.reject(unavailable())
      else result.resolve()
    }
    const discard = () => {
      // mqtt's QoS-0 backpressure callback waits on drain. A closed stream
      // cannot drain. Remove that callback before settling the dropped write.
      let removed = false
      if (stream.listeners('drain').includes(finish)) {
        stream.removeListener('drain', finish)
        removed = true
      }
      // Only reclaim an explicitly owned queued packet. A callback retained
      // elsewhere must still drain; absence from drain is not cancellation.
      for (let i = client.queue.length - 1; i >= 0; i--) {
        if (client.queue[i]?.cb !== finish) continue
        client.queue.splice(i, 1)
        removed = true
      }
      if (removed) finish(unavailable())
    }
    retain(result.promise)
    // A write prepared before close may not reach the socket afterwards: the
    // destroyed stream discards bytes and its outcome is never observable.
    if (stopped) {
      result.reject(unavailable())
      return result.promise
    }
    try {
      stream.once('close', discard)
      client.publish(topic, payload, { qos: 0, retain: false }, finish)
    } catch (error) {
      stream.removeListener('close', discard)
      result.reject(unavailable(error))
    }
    return result.promise
  }
  function controlTopic(type: string) {
    return `anycubic/anycubicCloud/v1/printer/public/${serial}/${type}/request`
  }
  function matchesFileTopic(topic: string) {
    return ['info', 'file', 'print'].some(
      (type) =>
        topic === `anycubic/anycubicCloud/v1/slicer/printer/${serial}/${type}`,
    )
  }
  function prepareWrite(topic: string, payload: string, maxBytes: number) {
    // SUBACK follows mqtt's connect event, after the outgoing store drain.
    // This transport only publishes QoS 0 and never queues it offline.
    if (!subscribed || !requestAvailable(payload, maxBytes)) throw unavailable()
    return () => write(topic, payload)
  }
  function preparePublish(request: ReturnType<typeof buildAnycubicCommand>) {
    return prepareWrite(
      controlTopic(request.type),
      JSON.stringify(request),
      1024,
    )
  }
  function prepareFile(topic: string, payload: string) {
    if (!matchesFileTopic(topic)) throw unavailable()
    return prepareWrite(topic, payload, 2048)
  }
  function legacyWrite(
    topic: string,
    payload: string,
    beforeSend: () => boolean,
  ) {
    return new Promise<void>((resolve, reject) => {
      if (!beforeSend()) {
        reject(new Error('Anycubic request denied'))
        return
      }
      void write(topic, payload).then(resolve, reject)
    })
  }
  function publish(
    request: ReturnType<typeof buildAnycubicCommand>,
    beforeSend: () => boolean,
  ): Promise<void> {
    const payload = JSON.stringify(request)
    if (!requestAvailable(payload, 1024)) return Promise.reject(unavailable())
    return legacyWrite(controlTopic(request.type), payload, beforeSend)
  }
  function publishFile(
    topic: string,
    payload: string,
    beforeSend: () => boolean,
  ): Promise<void> {
    if (!matchesFileTopic(topic) || !requestAvailable(payload, 2048))
      return Promise.reject(unavailable())
    return legacyWrite(topic, payload, beforeSend)
  }
  /**
   * Requests of the `models.ts` models go to the `web` topic: the one their
   * reference was validated with on hardware (evidence doc, source H1).
   */
  function publishWeb(
    request: Readonly<{ type: string }>,
    beforeSend: () => boolean,
  ): Promise<void> {
    const payload = JSON.stringify(request)
    if (
      !['info', 'light', 'print'].includes(request.type) ||
      !requestAvailable(payload, 1024)
    )
      return Promise.reject(unavailable())
    return legacyWrite(
      `anycubic/anycubicCloud/v1/web/printer/${serial}/${request.type}`,
      payload,
      beforeSend,
    )
  }
  /**
   * The `web` topic twin of `publishWeb` for a guarded handoff: the same bytes
   * and the same availability checks now, one synchronous write later. It
   * calls no gate, so the guarded interval holds no second authority call.
   */
  function prepareWebPublish(request: Readonly<{ type: string }>) {
    const payload = JSON.stringify(request)
    if (!['info', 'light', 'print'].includes(request.type)) throw unavailable()
    return prepareWrite(
      `anycubic/anycubicCloud/v1/web/printer/${serial}/${request.type}`,
      payload,
      1024,
    )
  }
  return {
    done: closed.promise,
    close,
    publish,
    publishFile,
    publishWeb,
    preparePublish,
    prepareFile,
    prepareWebPublish,
  }
}
