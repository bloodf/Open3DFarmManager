// SPDX-License-Identifier: GPL-3.0-only
//
// kobracontrol, by bloodf (pyproject `authors = [{ name = "bloodf" }]`,
// `license = "GPL-3.0-only"`). The ported source files carry no per-file
// copyright line. kobracontrol's NOTICE.md credits two GPL-3.0 upstreams of
// its protocol code: KX-Bridge, copyright viewit and KX-Bridge contributors,
// and Kobralink, by NatHacks (topics and message envelope in kobra.py).
//
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570:src/kobracontrol/connection.py
//   (POLL_EVERY, RETRY_FIRST/RETRY_MAX, STABLE_AFTER, CONNECT_QUERIES,
//   HELD_AFTER, Connection._backoff, Connection._step, Connection._poll,
//   Connection._one_client_refused, Connection.retry)
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570:src/kobracontrol/kobra.py
//   (Printer._topic for the "slicer" kind, Printer._publish request body)
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570:src/kobracontrol/profiles.py
//   (the `single_client` flag of PROFILES)
//
// Modified for Open3DFarmManager, 2026-12-04: Python-to-TypeScript port as
// pure functions driven by the AGPL Connector transport (transport.ts) on
// mqtt.js timers instead of a thread loop. The first retry delay is the
// Connector's configured reconnect delay rather than RETRY_FIRST; the
// Connector keeps its own reconnect-count bound. Only the read-only queries
// below are kept: no other command, no certificate recovery, no HTTP
// credential fetch, no OrcaSlicer permission handling.
//
// This program is free software: you can redistribute it and/or modify it
// under the terms of the GNU General Public License as published by the Free
// Software Foundation, version 3 of the License.
//
// This program is distributed in the hope that it will be useful, but WITHOUT
// ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
// FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for
// more details. You should have received a copy of the GNU General Public
// License along with this program. If not, see <https://www.gnu.org/licenses/>.

import { randomUUID } from 'node:crypto'

/** connection.py POLL_EVERY: ms between read-only polls while connected. */
export const KOBRA_POLL_EVERY_MS = 5000
/** connection.py RETRY_MAX: the growing retry delay stops here. */
export const KOBRA_RETRY_MAX_MS = 60000
/** connection.py STABLE_AFTER: a session this long restarts the delay. */
export const KOBRA_STABLE_AFTER_MS = 30000
/**
 * connection.py HELD_AFTER: failed logins in a row on a one-client printer
 * before timed retries stop until the operator retries.
 */
export const KOBRA_HELD_AFTER = 3

export type KobraReadQuery = readonly [
  type: 'info' | 'print' | 'multiColorBox',
  action: 'query' | 'getInfo',
]

/** connection.py CONNECT_QUERIES: the read-only snapshot after login. */
export const KOBRA_CONNECT_QUERIES: readonly KobraReadQuery[] = Object.freeze([
  ['info', 'query'],
  ['print', 'query'],
  ['multiColorBox', 'getInfo'],
] as const)

/**
 * profiles.py PROFILES entries with `single_client=True`: the printer's MQTT
 * broker takes one LAN client at a time, so a refused login means another
 * app holds it and retrying on a timer never helps.
 */
const SINGLE_CLIENT_MODELS: ReadonlySet<string> = new Set([
  '20024', // Anycubic Kobra 3
  '20027', // Anycubic Kobra 3 V2
  '20026', // Anycubic Kobra 3 Max
  '20025', // Anycubic Kobra S1
  '20029', // Anycubic Kobra S1 Max
  '20028', // Anycubic Kobra 4
])

export function kobraSingleClient(modelId: string): boolean {
  return SINGLE_CLIENT_MODELS.has(modelId)
}

/**
 * Connection._poll: the snapshot on login, then info/query every poll, plus
 * print/query while printing or paused, plus multiColorBox/getInfo every
 * poll ("an answer to the first getInfo alone left a Kobra X ... with no
 * slots"). Every entry is a read.
 */
export function kobraPollQueries(
  initial: boolean,
  printing: boolean,
): readonly KobraReadQuery[] {
  if (initial) return KOBRA_CONNECT_QUERIES
  const queries: KobraReadQuery[] = [['info', 'query']]
  if (printing) queries.push(['print', 'query'])
  queries.push(['multiColorBox', 'getInfo'])
  return queries
}

/** kobra.py Printer._topic(kind="slicer") and Printer._publish body. */
export function kobraReadRequest(serial: string, query: KobraReadQuery) {
  const [type, action] = query
  return {
    topic: `anycubic/anycubicCloud/v1/slicer/printer/${serial}/${type}`,
    payload: JSON.stringify({
      type,
      action,
      msgid: randomUUID(),
      timestamp: Date.now(),
      data: null,
    }),
  }
}

/** Connection._backoff: double the delay, up to RETRY_MAX. */
export function kobraNextRetryDelay(delayMs: number): number {
  return Math.min(delayMs * 2, KOBRA_RETRY_MAX_MS)
}

/**
 * Connection._step after a session ends: a session that stayed up for
 * STABLE_AFTER starts the delay again from the first one; a short one keeps
 * the grown delay. Never reconnect at once either way.
 */
export function kobraDelayAfterSession(
  openedAtMs: number,
  nowMs: number,
  delayMs: number,
  firstDelayMs: number,
): number {
  return nowMs - openedAtMs >= KOBRA_STABLE_AFTER_MS ? firstDelayMs : delayMs
}

/**
 * Connection._one_client_refused: count a login that failed before the
 * session opened. On a one-client printer, HELD_AFTER of them in a row hold
 * the loop until the operator retries. Other printers never hold.
 */
export function kobraCountRefusal(
  modelId: string,
  refusals: number,
): { refusals: number; held: boolean } {
  if (!kobraSingleClient(modelId)) return { refusals, held: false }
  const next = refusals + 1
  return { refusals: next, held: next >= KOBRA_HELD_AFTER }
}
