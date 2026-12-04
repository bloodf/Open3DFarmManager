import { uuidPattern } from './integration-auth.ts'

export function spoolIdentity(
  serviceId: string | null | undefined,
  spoolId: number | null | undefined,
) {
  // A key without a valid source and spool ID could match another source's.
  if (
    !serviceId ||
    !uuidPattern.test(serviceId) ||
    typeof spoolId !== 'number' ||
    !Number.isSafeInteger(spoolId) ||
    spoolId < 1
  )
    return undefined
  const id = serviceId.toLowerCase()
  return { serviceId: id, spoolKey: `${id}:${spoolId}` }
}

export function publishSpoolBinding<T extends Record<string, unknown>>({
  serviceId,
  serviceSpoolId,
  ...row
}: T) {
  if (typeof serviceId !== 'string' || typeof serviceSpoolId !== 'number')
    return row
  const identity = spoolIdentity(serviceId, serviceSpoolId)
  return identity ? { ...row, ...identity, serviceSpoolId } : row
}
