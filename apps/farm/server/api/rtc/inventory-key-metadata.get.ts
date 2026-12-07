// SPDX-License-Identifier: AGPL-3.0-or-later
import { useRuntimeConfig } from 'nuxt/server'
import { createSpoolReadKeyMetadataHandler } from '../../utils/spool-read-key-metadata-handler.ts'

export default createSpoolReadKeyMetadataHandler(
  () => useRuntimeConfig().spoolReadKeyMetadata,
)
