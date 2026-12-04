// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export type ConnectionReason = {
  kind: 'refused' | 'timeout' | 'unknown' | 'other'
  message: string
}
export type SourceFailure =
  | { kind: 'connection'; reason: ConnectionReason }
  | { kind: 'bad-address'; message: string }
  | { kind: 'http'; code: number }
export type FailureResult<T> =
  | { kind: 'result'; value: T }
  | { kind: 'refused'; reason: 'malformed' | 'bounds' }

const limit = 4096
const refused = (reason: 'malformed' | 'bounds') => ({
  kind: 'refused' as const,
  reason,
})

/** Classify a transport error without exposing its text or performing a request. */
export function sourceFailureWhy(
  reason: ConnectionReason,
): FailureResult<ConnectionReason['kind']> {
  if (
    !reason ||
    typeof reason.message !== 'string' ||
    !['refused', 'timeout', 'unknown', 'other'].includes(reason.kind)
  )
    return refused('malformed')
  if (reason.message.length > limit) return refused('bounds')
  const why =
    reason.kind === 'refused'
      ? 'refused'
      : reason.kind === 'timeout' || reason.message.includes('timed out')
        ? 'timeout'
        : reason.kind
  return { kind: 'result', value: why }
}

/** Render a safe Spoolman error without displaying the endpoint or exception. */
export function spoolmanUnreachable(
  failure: SourceFailure,
  address: string,
): FailureResult<string> {
  if (typeof address !== 'string' || !failure || typeof failure !== 'object')
    return refused('malformed')
  if (address.length > limit) return refused('bounds')
  if (failure.kind === 'bad-address') {
    if (typeof failure.message !== 'string') return refused('malformed')
    if (failure.message.length > limit) return refused('bounds')
    return { kind: 'result', value: 'O endereço do Spoolman é inválido.' }
  }
  if (failure.kind === 'http') {
    if (
      !Number.isSafeInteger(failure.code) ||
      failure.code < 100 ||
      failure.code > 999
    )
      return refused('malformed')
    return {
      kind: 'result',
      value: `O Spoolman respondeu com um erro (HTTP ${failure.code}).`,
    }
  }
  if (failure.kind !== 'connection') return refused('malformed')
  const why = sourceFailureWhy(failure.reason)
  if (why.kind === 'refused') return why
  const value =
    why.value === 'refused'
      ? 'O Spoolman recusou a conexão. Verifique se ele está em execução.'
      : why.value === 'timeout'
        ? 'O Spoolman demorou demais para responder.'
        : why.value === 'unknown'
          ? 'O endereço do Spoolman não foi encontrado na rede.'
          : 'Não foi possível conectar ao Spoolman.'
  return { kind: 'result', value }
}

export function sourceNoAnswer(
  reason: ConnectionReason,
  who: 'Bambu Cloud' | 'GitHub',
): FailureResult<string> {
  if (who !== 'Bambu Cloud' && who !== 'GitHub') return refused('malformed')
  const why = sourceFailureWhy(reason)
  if (why.kind === 'refused') return why
  const cause =
    why.value === 'refused'
      ? 'a conexão foi recusada'
      : why.value === 'timeout'
        ? 'a resposta demorou demais'
        : why.value === 'unknown'
          ? 'o endereço não foi encontrado'
          : 'sem conexão'
  return {
    kind: 'result',
    value: `Não foi possível conectar a ${who}: ${cause}.`,
  }
}

export function sourceUnread(
  message: string,
  errorType: string,
): FailureResult<{ ok: false; error: string }> {
  if (
    typeof message !== 'string' ||
    typeof errorType !== 'string' ||
    !errorType
  )
    return refused('malformed')
  if (message.length > limit || errorType.length > limit)
    return refused('bounds')
  return {
    kind: 'result',
    value: { ok: false, error: 'Não foi possível ler a resposta.' },
  }
}

/** Evaluate previously recorded consecutive failures; no source is contacted. */
export function sourceFailing(failures: number): FailureResult<boolean> {
  if (!Number.isSafeInteger(failures) || failures < 0)
    return refused('malformed')
  return { kind: 'result', value: failures >= 2 }
}

/** Preserve current failures independently of the last successful answer. */
export function sourceFailureStatus(
  failures: number,
  hasLastGood: boolean,
): FailureResult<{ failures: number; failing: boolean; hasLastGood: boolean }> {
  if (typeof hasLastGood !== 'boolean') return refused('malformed')
  const failing = sourceFailing(failures)
  if (failing.kind === 'refused') return failing
  return {
    kind: 'result',
    value: { failures, failing: failing.value, hasLastGood },
  }
}

export interface SourceObservation {
  key: string
  failures: number
  hasLastGood: boolean
}

/** Look up the saved source in a supplied observation snapshot. */
export function sourceObservationSnapshot(input: {
  source: unknown
  spoolmanUrl: string
  observations: readonly SourceObservation[]
}): FailureResult<{
  observed: boolean
  failures: number
  failing: boolean
  hasLastGood: boolean
}> {
  if (
    !input ||
    typeof input.spoolmanUrl !== 'string' ||
    !Array.isArray(input.observations)
  )
    return refused('malformed')
  if (input.spoolmanUrl.length > limit || input.observations.length > 256)
    return refused('bounds')
  const clean = (key: string) => key.trim().replace(/\/+$/, '')
  const selectedKey = clean(
    input.source === 'bambu' ? 'bambu' : input.spoolmanUrl,
  )
  const keys = new Set<string>()
  let selected: SourceObservation | undefined
  for (const observation of input.observations) {
    if (
      !observation ||
      typeof observation.key !== 'string' ||
      typeof observation.hasLastGood !== 'boolean' ||
      !Number.isSafeInteger(observation.failures) ||
      observation.failures < 0
    )
      return refused('malformed')
    if (observation.key.length > limit) return refused('bounds')
    const key = clean(observation.key)
    if (keys.has(key)) return refused('malformed')
    keys.add(key)
    if (key === selectedKey) selected = observation
  }
  const failures = selected?.failures ?? 0
  return {
    kind: 'result',
    value: {
      observed: selected !== undefined,
      failures,
      failing: failures >= 2,
      hasLastGood: selected?.hasLastGood ?? false,
    },
  }
}

/** Classify supplied state only. Authentication and observation details are never returned. */
export function sourceReadiness(input: {
  source: unknown
  spoolmanUrl: string
  bambuAuthenticated: boolean
  observations: readonly SourceObservation[]
}): FailureResult<{
  source: 'spoolman' | 'bambu'
  status: 'missing' | 'unknown' | 'ok' | 'unreachable'
  signin: boolean
}> {
  if (!input || typeof input.bambuAuthenticated !== 'boolean')
    return refused('malformed')
  const snapshot = sourceObservationSnapshot(input)
  if (snapshot.kind === 'refused') return snapshot
  const source = input.source === 'bambu' ? 'bambu' : 'spoolman'
  const key =
    source === 'bambu' ? 'bambu' : input.spoolmanUrl.trim().replace(/\/+$/, '')
  if (!key)
    return {
      kind: 'result',
      value: { source, status: 'missing', signin: false },
    }
  if (source === 'bambu' && !input.bambuAuthenticated)
    return {
      kind: 'result',
      value: { source, status: 'missing', signin: true },
    }
  const { observed, failing, hasLastGood } = snapshot.value
  const status =
    !observed || (!failing && !hasLastGood)
      ? 'unknown'
      : !failing
        ? 'ok'
        : hasLastGood
          ? 'unreachable'
          : 'missing'
  return { kind: 'result', value: { source, status, signin: false } }
}
