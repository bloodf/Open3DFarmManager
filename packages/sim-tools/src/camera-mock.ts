// SPDX-License-Identifier: MIT
import { createServer as createHttpServer } from 'node:http'
import { createServer as createTcpServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createCameraServer } from '../../sim-cams/src/server.ts'
import { flvTag, loadFlvFixture } from './flv-fixture.ts'

export interface CameraFlvRequestRecord {
  method: string
  url: string
  status: number
}

/**
 * Loopback-only cameras. Each instance owns all of its sockets and timers.
 *
 * With `captureGated` the HTTP-FLV endpoint is opt-in capture-gated: it only
 * serves the synthetic token issued by the current capture session. Without it
 * the stream stays always live at `/live/<token>`.
 */
export async function startCameraMock(
  options: { rtspPort?: number; token?: string; captureGated?: boolean } = {},
) {
  const fixture = await loadFlvFixture()
  const token = options.token ?? 'camera-token'
  const state = { stall: false, disconnect: false }
  const captureGated = options.captureGated === true
  const capture = {
    token: undefined as string | undefined,
    starts: 0,
    stops: 0,
    accepted: 0,
    rejected: 0,
    closed: 0,
  }
  const flvRequests: CameraFlvRequestRecord[] = []
  const flvResponses = new Set<{ destroy: () => unknown }>()
  const flvPath = () =>
    captureGated
      ? capture.token === undefined
        ? undefined
        : `/live/${capture.token}`
      : `/live/${token}`
  const startCapture = () => {
    capture.starts++
    if (capture.token === undefined) {
      do capture.token = `capture-${randomBytes(8).toString('hex')}`
      while (capture.token === token)
    }
    return { token: capture.token, url: `${flvBase}/live/${capture.token}` }
  }
  const stopCapture = () => {
    capture.stops++
    capture.token = undefined
    for (const response of [...flvResponses]) {
      capture.closed++
      response.destroy()
    }
    flvResponses.clear()
  }
  const sockets = new Set<Socket>()
  const timers = new Set<ReturnType<typeof setInterval>>()
  const rtsp = createTcpServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => sockets.delete(socket))
    let buffer = ''
    let sequence = 0
    let unitIndex = 0
    let timestamp = 0
    let timer: ReturnType<typeof setInterval> | undefined
    socket.once('close', () => {
      if (timer) {
        clearInterval(timer)
        timers.delete(timer)
      }
    })
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1')
      while (buffer.includes('\r\n\r\n')) {
        const end = buffer.indexOf('\r\n\r\n')
        const request = buffer.slice(0, end)
        buffer = buffer.slice(end + 4)
        const method = request.split(' ')[0]
        const cseq = /CSeq:\s*(\d+)/i.exec(request)?.[1] ?? '1'
        let body = ''
        let headers = ''
        if (method === 'OPTIONS') {
          headers =
            'Public: OPTIONS, DESCRIBE, SETUP, PLAY, GET_PARAMETER, TEARDOWN\r\n'
        } else if (method === 'DESCRIBE') {
          body = `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=Mock camera\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\na=control:*\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 packetization-mode=1;profile-level-id=${fixture.sps.subarray(1, 4).toString('hex')};sprop-parameter-sets=${fixture.sps.toString('base64')},${fixture.pps.toString('base64')}\r\na=control:trackID=0\r\n`
          headers = `Content-Type: application/sdp\r\nContent-Length: ${Buffer.byteLength(body)}\r\n`
        } else if (method === 'SETUP')
          headers =
            'Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\nSession: mock\r\n'
        else if (['PLAY', 'GET_PARAMETER', 'TEARDOWN'].includes(method ?? ''))
          headers = 'Session: mock\r\n'
        else {
          socket.write(
            `RTSP/1.0 405 Method Not Allowed\r\nCSeq: ${cseq}\r\n\r\n`,
          )
          continue
        }
        socket.write(
          `RTSP/1.0 200 OK\r\nCSeq: ${cseq}\r\n${headers}\r\n${body}`,
        )
        if (method === 'PLAY' && !timer) {
          const send = () => {
            if (state.disconnect) {
              socket.destroy()
              return
            }
            if (state.stall) return
            const accessUnit = fixture.accessUnits[unitIndex]!
            unitIndex = (unitIndex + 1) % fixture.accessUnits.length
            for (const [nalIndex, nal] of accessUnit.entries()) {
              const fragments: Buffer[] = []
              if (nal.length <= 1200) fragments.push(nal)
              else
                for (let offset = 1; offset < nal.length; offset += 1198) {
                  const last = offset + 1198 >= nal.length
                  fragments.push(
                    Buffer.concat([
                      Buffer.from([
                        (nal[0]! & 0xe0) | 28,
                        (nal[0]! & 31) |
                          (offset === 1 ? 0x80 : 0) |
                          (last ? 0x40 : 0),
                      ]),
                      nal.subarray(offset, offset + 1198),
                    ]),
                  )
                }
              for (const [index, payload] of fragments.entries()) {
                const rtp = Buffer.alloc(12)
                rtp[0] = 0x80
                rtp[1] =
                  96 |
                  (nalIndex === accessUnit.length - 1 &&
                  index === fragments.length - 1
                    ? 0x80
                    : 0)
                rtp.writeUInt16BE(sequence++ & 0xffff, 2)
                rtp.writeUInt32BE(timestamp >>> 0, 4)
                rtp.writeUInt32BE(1, 8)
                const head = Buffer.alloc(4)
                head[0] = 36
                head.writeUInt16BE(rtp.length + payload.length, 2)
                socket.write(Buffer.concat([head, rtp, payload]))
              }
            }
            timestamp += 18000
          }
          timer = setInterval(send, 200)
          timers.add(timer)
          send()
        }
      }
    })
  })
  const camera = await createCameraServer()
  let flvBase = ''
  const flv = createHttpServer((req, res) => {
    const method = req.method ?? 'GET'
    const url = req.url ?? ''
    const record = (status: number) => {
      flvRequests.push({ method, url, status })
    }
    if (captureGated && method !== 'GET') {
      capture.rejected++
      record(405)
      res.writeHead(405, { Allow: 'GET' }).end()
      return
    }
    if (url !== flvPath()) {
      capture.rejected++
      record(403)
      res.writeHead(403).end()
      return
    }
    capture.accepted++
    record(200)
    flvResponses.add(res)
    res.once('close', () => flvResponses.delete(res))
    res.writeHead(200, {
      'Content-Type': 'video/x-flv',
      'Cache-Control': 'no-store',
    })
    res.write(Buffer.concat([fixture.header, flvTag(fixture.config, 0)]))
    let time = 0
    let unitIndex = 0
    const send = () => {
      if (state.disconnect) {
        res.destroy()
        return
      }
      if (state.stall) return
      const payload = fixture.frames[unitIndex]!
      unitIndex = (unitIndex + 1) % fixture.frames.length
      if (payload.length === 0) return
      res.write(flvTag(payload, time))
      time += 100
    }
    const timer = setInterval(send, 100)
    timers.add(timer)
    res.once('close', () => {
      clearInterval(timer)
      timers.delete(timer)
    })
    send()
  })
  try {
    camera.server.listen(0, '127.0.0.1')
    await once(camera.server, 'listening')
    rtsp.listen(options.rtspPort ?? 0, '127.0.0.1')
    await once(rtsp, 'listening')
    flv.listen(0, '127.0.0.1')
    await once(flv, 'listening')
  } catch (error) {
    await camera.close()
    rtsp.close()
    flv.close()
    throw error
  }
  const port = (server: typeof rtsp) => {
    const address = server.address()
    if (!address || typeof address === 'string')
      throw Error('Camera unavailable')
    return address.port
  }
  flvBase = `http://127.0.0.1:${port(flv)}`
  return {
    cameraUrl: `http://127.0.0.1:${port(camera.server)}`,
    rtspUrl: `rtsp://127.0.0.1:${port(rtsp)}/test`,
    flvUrl: captureGated ? undefined : `${flvBase}/live/${token}`,
    flvBase,
    state,
    capture: {
      gated: captureGated,
      /** Idempotent while active; a new synthetic token only after stop. */
      start: startCapture,
      /** Invalidate the token and destroy every open FLV response. */
      stop: stopCapture,
      active: () => capture.token !== undefined,
      token: () => capture.token,
      openStreams: () => flvResponses.size,
      counts: () => ({
        starts: capture.starts,
        stops: capture.stops,
        accepted: capture.accepted,
        rejected: capture.rejected,
        closed: capture.closed,
      }),
      requests: () => flvRequests.map((r) => ({ ...r })),
    },
    async close() {
      for (const timer of timers) clearInterval(timer)
      for (const socket of sockets) socket.destroy()
      flvResponses.clear()
      flv.closeAllConnections()
      await Promise.all([
        camera.close(),
        new Promise<void>((resolve) => rtsp.close(() => resolve())),
        new Promise<void>((resolve) => flv.close(() => resolve())),
      ])
    },
  }
}
