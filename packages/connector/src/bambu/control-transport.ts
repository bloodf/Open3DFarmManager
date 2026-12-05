import { connect as tlsConnect } from 'node:tls'
import { createHash } from 'node:crypto'
import { MqttClient } from 'mqtt'

import { z } from 'zod'

/**
 * Control-attempt transport. Same TLS trust, MQTT options and frame limits as
 * transport.ts; the only difference is that publish accepts one request built
 * locally by commands.ts instead of the three lifecycle verbs.
 */
const MAX_REQUEST_BYTES = 1024
const sequence = z.string().regex(/^[0-9]{1,16}$/)
// AMS HT ids and their tray indexes start at 128 (see ams.ts).
const amsHt = z.number().int().min(128).max(135)
const amsUnit = z.union([z.number().int().min(0).max(3), amsHt])
const amsTray = z.union([z.number().int().min(0).max(15), amsHt])
const ControlRequest = z.union([
  z.strictObject({
    print: z.strictObject({
      command: z.literal('set_ctt'),
      ctt_val: z.number().int().min(0).max(65),
      sequence_id: sequence,
    }),
  }),
  z.strictObject({
    print: z.strictObject({
      command: z.literal('set_bed_temp'),
      temp: z.number().int().min(0).max(120),
      sequence_id: sequence,
    }),
  }),
  z.strictObject({
    print: z.strictObject({
      command: z.literal('set_nozzle_temp'),
      extruder_index: z.number().int().min(0).max(1),
      target_temp: z.number().int().min(0).max(300),
      sequence_id: sequence,
    }),
  }),
  z.strictObject({
    print: z.strictObject({
      command: z.literal('set_fan'),
      fan_index: z.number().int().min(1).max(3),
      speed: z.number().int().min(0).max(100),
      sequence_id: sequence,
    }),
  }),
  z.strictObject({
    print: z.strictObject({
      command: z.literal('ams_change_filament'),
      ams_id: amsUnit.optional(),
      target: z.union([amsTray, z.literal(255)]),
      slot_id: z.union([z.number().int().min(0).max(3), z.literal(255)]),
      curr_temp: z.number().finite().min(0).max(300),
      tar_temp: z.number().finite().min(0).max(300),
      sequence_id: sequence,
    }),
  }),
  z.strictObject({
    print: z.strictObject({
      command: z.enum([
        'pause',
        'resume',
        'stop',
        'gcode_line',
        'print_speed',
        'project_file',
      ]),
      param: z.string().max(512).optional(),
      url: z.string().max(800).optional(),
      ams_mapping: z
        .array(z.number().int().min(-1).max(255))
        .max(64)
        .optional(),
      use_ams: z.boolean().optional(),
      sequence_id: sequence,
    }),
  }),
  z.strictObject({
    system: z.strictObject({
      command: z.literal('ledctrl'),
      led_node: z.literal('chamber_light'),
      led_mode: z.enum(['on', 'off']),
      sequence_id: sequence,
    }),
  }),
])
export type BambuControlRequest = z.infer<typeof ControlRequest>

export interface BambuControlTransportOptions {
  host: string
  port: number
  serial: string
  credentials: { username: string; password: string }
  caPem?: string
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
}

export function createBambuControlTransport(
  options: BambuControlTransportOptions,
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
    !/^[A-Za-z0-9_-]{1,128}$/.test(serial) ||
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
    throw new Error('Invalid Bambu transport options')
  const topic = `device/${serial}/report`
  let stopped = false
  let retries = 0
  let inflight = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = new Set<Promise<void>>()
  const unsent = new Map<Promise<void>, () => void>()
  const sent = new Map<
    Promise<void>,
    { detach: () => void; cancel: () => void }
  >()
  const streams = new Map<ReturnType<typeof tlsConnect>, Promise<void>>()
  let settle: () => void = () => {}
  let rejectClose: (error: unknown) => void = () => {}
  const done = new Promise<void>((resolve, reject) => {
    settle = resolve
    rejectClose = reject
  })
  void done.catch(() => {})
  function failClose(error: unknown) {
    // A rejected close is not socket quiescence. Settle command outcomes as
    // unknown now, while the rejected close retains failed writer ownership.
    for (const write of sent.values()) write.cancel()
    rejectClose(error)
  }
  const client = new MqttClient(
    () => {
      let remaining = 0
      let multiplier = 1
      let body = 0
      let header = true
      inflight = 0
      const socket = tlsConnect({
        host,
        port,
        ca: options.caPem,
        minVersion: 'TLSv1.2',
        // A configured exact certificate pin is an alternative trust anchor.
        rejectUnauthorized: !options.pinSha256,
      })
      streams.set(
        socket,
        new Promise<void>((resolve) => socket.once('close', resolve)),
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
      socket.once('secureConnect', () => {
        if (
          options.pinSha256 &&
          createHash('sha256')
            .update(socket.getPeerCertificate().raw)
            .digest('hex') !== options.pinSha256.toLowerCase()
        )
          socket.destroy(new Error('TLS pin mismatch'))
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
    for (const cancel of unsent.values()) cancel()
    unsent.clear()
    signal.removeEventListener('abort', abort)
    // Own the real socket-close barrier independently of MQTT's store callbacks.
    // In MQTT 5.17 QoS 0 backpressure retains our callback on stream `drain`;
    // forced end destroys the socket without ever invoking that callback.
    function drain() {
      const retained = [...sent.values()]
      for (const write of retained) write.detach()
      for (const socket of streams.keys()) socket.destroy()
      return Promise.all(streams.values()).then(() => {
        for (const write of retained) write.cancel()
        sent.clear()
      })
    }
    const drained = drain()
    try {
      client.end(true, {}, (error?: Error) => {
        if (error) {
          failClose(error)
          return
        }
        try {
          onConnection('closed')
          void drained.then(settle, failClose)
        } catch (error) {
          failClose(error)
        }
      })
    } catch (error) {
      failClose(error)
    }
    return done
  }
  client.on('error', () => {
    /* Connection errors are handled by close/retry without exposing credentials. */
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
      (packet.topic !== topic || ++inflight > limits.maxInflight)
    )
      void close()
  })
  client.on('message', (receivedTopic, payload) => {
    inflight = Math.max(0, inflight - 1)
    if (stopped || receivedTopic !== topic) return
    try {
      onReport(payload)
    } catch {
      void close()
    }
  })
  client.on('close', () => {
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
  function abort() {
    void close()
  }
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) void close()
  else client.connect()
  function preparePublish(request: unknown) {
    let payload: string
    try {
      payload = JSON.stringify(ControlRequest.parse(request))
    } catch {
      throw new Error('Bambu request unavailable')
    }
    if (
      stopped ||
      !client.connected ||
      Buffer.byteLength(payload) > MAX_REQUEST_BYTES ||
      pending.size >= limits.maxInflight
    )
      throw new Error('Bambu request unavailable')
    let resolve!: () => void
    let reject!: (error: Error) => void
    const completion = new Promise<void>((ok, fail) => {
      resolve = ok
      reject = fail
    })
    // Register before exposing the synchronous handoff, including unsent cancellation.
    let used = false
    let cancelled = false
    pending.add(completion)
    unsent.set(completion, () => {
      cancelled = true
      used = true
      pending.delete(completion)
      reject(new Error('Bambu request not sent'))
    })
    void completion.catch(() => {})
    return Object.freeze({
      completion,
      get cancelled() {
        return cancelled
      },
      send(): undefined {
        if (used) throw new Error('Bambu request already sent')
        if (stopped) throw new Error('Bambu request unavailable')
        used = true
        unsent.delete(completion)
        const stream = client.stream
        const callback = (error?: Error | null) => {
          pending.delete(completion)
          sent.delete(completion)
          if (stopped) reject(new Error('Bambu request outcome unknown'))
          else if (error) reject(new Error('Bambu request unavailable'))
          else resolve()
        }
        sent.set(completion, {
          // removeListener also removes EventEmitter's once wrapper by identity.
          detach: () => stream.removeListener('drain', callback),
          cancel: () => {
            pending.delete(completion)
            reject(new Error('Bambu request outcome unknown'))
          },
        })
        try {
          client.publish(
            `device/${serial}/request`,
            payload,
            { qos: 0, retain: false },
            callback,
          )
        } catch (error) {
          pending.delete(completion)
          sent.delete(completion)
          reject(new Error('Bambu request unavailable'))
          throw error
        }
        return undefined
      },
    })
  }
  function publish(request: unknown, beforeSend: () => boolean): Promise<void> {
    try {
      const prepared = preparePublish(request)
      if (beforeSend() !== true) throw new Error('Bambu request denied')
      prepared.send()
      return prepared.completion
    } catch (error) {
      return Promise.reject(error)
    }
  }
  return { done, close, publish, preparePublish }
}
