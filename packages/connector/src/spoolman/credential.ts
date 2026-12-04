import { z } from 'zod'
import { readPrivateJsonFile } from '../config/local.ts'

/** Private Connector custody record. Never leaves the Connector. */
export const SpoolmanCredential = z.strictObject({
  origin: z.string().min(1).max(2048),
  token: z.string().min(1).max(256).optional(),
  username: z.string().min(1).max(256).optional(),
  password: z.string().min(1).max(256).optional(),
})
export type SpoolmanCredential = z.infer<typeof SpoolmanCredential>

/** Fixed refusal for a configured token that cannot be sent; carries no secret. */
const UNSENDABLE_TOKEN = 'Invalid Spoolman token'

/**
 * fetch quotes a refused header value in its error, which would leak it.
 * A configured token that cannot be sent is refused outright: dropping the
 * header would send the request anonymously instead.
 */
function sendable(authorization: string): string {
  let valid = true
  try {
    new Headers({ authorization })
  } catch {
    valid = false
  }
  // Thrown outside the catch so the fetch error never becomes a cause.
  if (!valid) throw new Error(UNSENDABLE_TOKEN)
  return authorization
}

/**
 * Authorization header value for a credential, or undefined without one.
 * Throws a fixed error, before any request, for a token that cannot be sent.
 */
export function spoolmanAuthorization(
  credential: Pick<SpoolmanCredential, 'token' | 'username' | 'password'>,
): string | undefined {
  if (credential.token) return sendable(`Bearer ${credential.token}`)
  if (credential.username && credential.password)
    return `Basic ${Buffer.from(
      `${credential.username}:${credential.password}`,
      'utf8',
    ).toString('base64')}`
  return undefined
}

/**
 * Reads the private credential file for an origin. A missing, unsafe or
 * foreign-origin file yields no header: the read then fails closed as
 * unauthorized instead of sending secrets to another origin. A record for
 * this origin whose token cannot be sent throws a fixed error instead, so
 * the caller never falls back to an anonymous request.
 */
export function readSpoolmanAuthorization(
  credentialFile: string | undefined,
  origin: string,
): string | undefined {
  if (!credentialFile) return undefined
  let credential: SpoolmanCredential
  try {
    credential = SpoolmanCredential.parse(
      readPrivateJsonFile(credentialFile, { maxBytes: 4096 }),
    )
  } catch {
    return undefined
  }
  return credential.origin === origin
    ? spoolmanAuthorization(credential)
    : undefined
}
