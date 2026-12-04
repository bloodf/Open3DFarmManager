import type { PrinterNetworkPolicy } from '../provisioning/policy.ts'
import { probePrinterHost } from '../discovery/probe.ts'
import { discoverPrinters } from '../discovery/index.ts'
import {
  DISCOVERY_TIMEOUT_MS,
  MAX_DISCOVERY_RESULTS,
  DiscoveryPrinter,
  type DiscoveryResult,
} from '../../../farm-protocol/src/configuration-discovery.ts'
import type { ConfigurationAuthority } from './configuration-authority.ts'

import { startDiscoveryScan } from './background-discovery.ts'

export type DiscoveryScanner = typeof discoverPrinters

/**
 * Marks the deadline branch. A scan that settled without a usable result is
 * a failure, never a timeout: only the expiry of the deadline itself may be
 * reported as one.
 */
const DEADLINE = Symbol('configuration-discovery-deadline')

/** Signed sessions always supply the runtime network policy. */
export async function scanConfigurationDiscovery(
  _authority: ConfigurationAuthority,
  requestId: string,
  scan: DiscoveryScanner = discoverPrinters,
  host?: string,
  policy?: PrinterNetworkPolicy,
  probe: typeof probePrinterHost = probePrinterHost,
): Promise<DiscoveryResult> {
  if (host !== undefined && policy !== undefined && !policy.allows(host))
    return { request_id: requestId, ok: false, reason: 'failed' }
  let timer: ReturnType<typeof setTimeout> | undefined
  // Leave room for socket setup and cleanup inside the five-second deadline.
  const work = startDiscoveryScan(async () =>
    host === undefined
      ? scan({ timeout: DISCOVERY_TIMEOUT_MS - 500 })
      : probe(host).then((printer) => (printer ? [printer] : [])),
  )
  // Keep the lease until the scanner settles, even if it ignores its timeout.
  if (!work) return { request_id: requestId, ok: false, reason: 'busy' }
  try {
    const results = await Promise.race([
      work,
      new Promise<typeof DEADLINE>((resolve) => {
        timer = setTimeout(() => resolve(DEADLINE), DISCOVERY_TIMEOUT_MS)
      }),
    ])
    if (results === DEADLINE)
      return { request_id: requestId, ok: false, reason: 'timeout' }
    const unique = new Map<string, DiscoveryPrinterValue>()
    for (const result of results) {
      // Whitelist fields; discovery implementations never export credentials.
      const parsed = DiscoveryPrinter.safeParse(result)
      if (!parsed.success) continue
      const p = parsed.data
      const key = `${p.vendor}:${p.serial ?? p.host}:${p.port ?? ''}`
      if (!unique.has(key)) unique.set(key, p)
      if (unique.size === MAX_DISCOVERY_RESULTS) break
    }
    return { request_id: requestId, ok: true, printers: [...unique.values()] }
  } catch {
    return { request_id: requestId, ok: false, reason: 'failed' }
  } finally {
    clearTimeout(timer)
  }
}
type DiscoveryPrinterValue = ReturnType<typeof DiscoveryPrinter.parse>
