import type { Page, Request, TestInfo } from '@playwright/test'

const FRAME_TAGS = new Set([
  'browser.begin',
  'browser.challenge',
  'browser.proof',
  'browser.wait',
  'rtc.ready',
  'rtc.offer',
  'rtc.answer',
  'rtc.binding',
  'rtc.ice',
  'rtc.close',
  'pause.begin',
  'pause.binding',
  'pause.browser-proof',
  'pause.challenge',
  'pause.connector-attach',
  'pause.connector-begin',
  'pause.connector-context-proof',
  'pause.connector-inbox-challenge',
  'pause.connector-inbox-proof',
  'pause.connector-inbox-ready',
  'pause.connector-retry',
  'pause.context-challenge',
  'pause.context-request',
  'pause.ready',
  'pause.retry',
])

// The only HTTP routes observed. Nothing but the phase label leaves this file.
const PAUSE_ROUTES = [
  {
    phase: 'pause-metadata',
    method: 'GET',
    pathname: '/api/signalling/pause-metadata',
  },
  {
    phase: 'pause-challenge',
    method: 'POST',
    pathname: '/api/pause-authority/challenges',
  },
  {
    phase: 'pause-capability',
    method: 'POST',
    pathname: '/api/pause-authority/capabilities',
  },
] as const
const PAUSE_REQUEST_LIMIT = 64

type PauseRequest = {
  sequence: number
  phase: (typeof PAUSE_ROUTES)[number]['phase']
  startedAtMs: number
  /** Response headers or failure, whichever Node observed first. */
  settledAtMs: number | null
  durationMs: number | null
  statusClass: '1xx' | '2xx' | '3xx' | '4xx' | '5xx' | 'other' | null
  failure: 'aborted' | 'timeout' | 'connection' | 'other' | null
}

function pausePhase(request: Request, origin: string) {
  const url = new URL(request.url())
  if (url.origin !== origin || url.search !== '' || url.hash !== '')
    return undefined
  return PAUSE_ROUTES.find(
    (route) =>
      route.pathname === url.pathname && route.method === request.method(),
  )?.phase
}

function statusClass(status: number): PauseRequest['statusClass'] {
  const group = Math.floor(status / 100)
  return group >= 1 && group <= 5
    ? (`${group}xx` as PauseRequest['statusClass'])
    : 'other'
}

function failureClass(text: string): PauseRequest['failure'] {
  if (/ABORTED|cancel/i.test(text)) return 'aborted'
  if (/TIMED_OUT|timeout/i.test(text)) return 'timeout'
  if (/CONNECTION|EMPTY_RESPONSE|SOCKET/i.test(text)) return 'connection'
  return 'other'
}

function frameTag(payload: string | Buffer): string {
  if (typeof payload !== 'string') return 'binary'
  try {
    const value: unknown = JSON.parse(payload)
    if (value && typeof value === 'object' && 't' in value) {
      const tag = value.t
      if (typeof tag === 'string' && FRAME_TAGS.has(tag)) return tag
    }
  } catch {
    // Count malformed frames without retaining their contents.
  }
  return 'other'
}

export function recordJourneyDiagnostics() {
  const counts: Record<string, number> = {}
  const count = (tag: string) => {
    counts[tag] = (counts[tag] ?? 0) + 1
  }
  const requests: PauseRequest[] = []
  const tracked = new WeakMap<Request, PauseRequest>()
  let sequence = 0
  let dropped = 0
  const settle = (request: Request, apply: (entry: PauseRequest) => void) => {
    const entry = tracked.get(request)
    if (!entry) return
    if (entry.settledAtMs === null) {
      entry.settledAtMs = Math.round(performance.now())
      entry.durationMs = entry.settledAtMs - entry.startedAtMs
    }
    apply(entry)
  }
  const watchPauseRequests = (page: Page, origin: string) => {
    page.on('request', (request) => {
      try {
        const phase = pausePhase(request, origin)
        if (!phase) return
        const entry: PauseRequest = {
          sequence: ++sequence,
          phase,
          startedAtMs: Math.round(performance.now()),
          settledAtMs: null,
          durationMs: null,
          statusClass: null,
          failure: null,
        }
        tracked.set(request, entry)
        requests.push(entry)
        if (requests.length > PAUSE_REQUEST_LIMIT) {
          requests.shift()
          dropped++
        }
      } catch {
        // Observation must never affect the journey.
      }
    })
    page.on('response', (response) => {
      try {
        settle(response.request(), (entry) => {
          entry.statusClass = statusClass(response.status())
        })
      } catch {
        // Observation must never affect the journey.
      }
    })
    page.on('requestfailed', (request) => {
      try {
        settle(request, (entry) => {
          entry.failure = failureClass(request.failure()?.errorText ?? '')
        })
      } catch {
        // Observation must never affect the journey.
      }
    })
  }
  return {
    /** Pause HTTP routes are observed only when the app `origin` is given. */
    watch(_name: string, page: Page, origin?: string) {
      if (origin !== undefined) watchPauseRequests(page, origin)
      page.on('console', (message) => {
        if (message.type() === 'error') count('console.error')
        if (message.type() === 'warning') count('console.warning')
      })
      page.on('pageerror', () => count('pageerror'))
      page.on('websocket', (socket) => {
        count('ws.open')
        socket.on('framesent', ({ payload }) =>
          count(`ws.sent.${frameTag(payload)}`),
        )
        socket.on('framereceived', ({ payload }) =>
          count(`ws.recv.${frameTag(payload)}`),
        )
        socket.on('socketerror', () => count('ws.error'))
        socket.on('close', () => count('ws.close'))
      })
    },
    pauseRequests() {
      return { dropped, entries: requests.map((entry) => ({ ...entry })) }
    },
    /** Counts of `pause.*` WebSocket frames only. */
    pauseFrames() {
      return Object.fromEntries(
        Object.entries(counts).filter(([tag]) =>
          /^ws\.(sent|recv)\.pause\./.test(tag),
        ),
      )
    },
    async attach(testInfo: TestInfo): Promise<void> {
      await testInfo.attach('browser-signalling.json', {
        body: JSON.stringify(counts, null, 2),
        contentType: 'application/json',
      })
    },
  }
}
