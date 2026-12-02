import { defineEventHandler } from 'nuxt/server'
import { patchIntegrationLibraryItemMetadata } from '../../../../../utils/integration-library-http.ts'
import type { IntegrationPrincipal } from '../../../../../utils/integration-auth.ts'

export default defineEventHandler((event) =>
  patchIntegrationLibraryItemMetadata(
    event.req,
    event.context.integrationAuth as IntegrationPrincipal,
    event.context.params?.itemId ?? '',
    event.res.headers,
  ),
)
