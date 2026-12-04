import { isAbsolute } from 'node:path'
import { z } from 'zod'
import {
  PairingProofOrigin,
  PairingProofAudience,
} from '../../../../packages/farm-protocol/src/pairing-proof.ts'
import { signallingBuildEnabled } from './signalling-build-policy.ts'
const databaseUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value)
      return (
        ['postgres:', 'postgresql:'].includes(url.protocol) &&
        !!url.hostname &&
        !!url.username &&
        !!url.password &&
        url.pathname.length > 1 &&
        !url.hash
      )
    } catch {
      return false
    }
  })
/** The Postgres client lets query parameters replace the URL's endpoint. */
function effectiveTarget(url: URL) {
  const query = Object.fromEntries(url.searchParams)
  return [
    query.host || url.hostname,
    query.port || url.port || '5432',
    query.database ?? url.pathname.slice(1),
  ]
}
const integer = (min: number, max: number) =>
  z
    .union([
      z.number(),
      z
        .string()
        .regex(/^[0-9]+$/)
        .transform(Number),
    ])
    .pipe(z.number().int().min(min).max(max))
const Config = z
  .strictObject({
    enabled: z.literal(true),
    origin: PairingProofOrigin.refine((value) => value.startsWith('https://')),
    issuer: z.string().min(1).max(256),
    audience: PairingProofAudience,
    readerDatabaseUrl: databaseUrl,
    proofDatabaseUrl: databaseUrl,
    publicKeyRegistryPath: z.string().min(1).max(2048).refine(isAbsolute),
    tokenTtlSeconds: integer(1, 3600),
    proofTtlMs: integer(1, 8000),
  })
  .refine((value) => {
    // A malformed URL still reaches this check, and Node's URL error carries the
    // whole input, password included. Refuse instead of letting it escape.
    try {
      const reader = new URL(value.readerDatabaseUrl),
        proof = new URL(value.proofDatabaseUrl)
      const target = effectiveTarget(reader),
        other = effectiveTarget(proof)
      return (
        reader.hostname === proof.hostname &&
        (reader.port || '5432') === (proof.port || '5432') &&
        reader.pathname === proof.pathname &&
        target.every((part, index) => part === other[index])
      )
    } catch {
      return false
    }
  }, 'Signalling pools must use the same dedicated database endpoint')
export type SignallingRuntimeConfig = z.infer<typeof Config>
export function parseSignallingRuntimeConfig(
  input: unknown,
): SignallingRuntimeConfig | null {
  if (!signallingBuildEnabled(input)) return null
  return Config.parse(input)
}
