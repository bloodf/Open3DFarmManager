export interface FirmwareStatus {
  current?: string
  latest?: string
  updateAvailable?: boolean
  components?: { name: string; current: string; latest?: string }[]
}

export function firmwareView(
  firmware?: FirmwareStatus,
  identityFirmware?: string | null,
) {
  const current =
    firmware?.current?.trim() || identityFirmware?.trim() || 'não identificado'
  const latest = firmware?.latest?.trim() || undefined
  const updateAvailable = firmware?.updateAvailable === true
  return {
    current,
    // The update flag can come from another component: never offer the running
    // version as the update.
    latest: updateAvailable && latest === current ? undefined : latest,
    updateAvailable,
    components: firmware?.components ?? [],
  }
}
