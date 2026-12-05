/** A confirmed write settles before the independent read refresh. */
export async function runUsageWrite(options: {
  current: () => boolean
  write: () => Promise<unknown>
  saved: () => void
  failed: (cause: unknown) => void
  refresh: () => Promise<void>
  refreshFailed: (cause: unknown) => void
}): Promise<void> {
  if (!options.current()) return
  try {
    await options.write()
  } catch (cause) {
    if (options.current()) options.failed(cause)
    return
  }
  if (!options.current()) return
  options.saved()
  try {
    await options.refresh()
  } catch (cause) {
    if (options.current()) options.refreshFailed(cause)
  }
}
