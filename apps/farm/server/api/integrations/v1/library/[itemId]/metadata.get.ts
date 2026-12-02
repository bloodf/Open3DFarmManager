import { defineEventHandler } from 'nuxt/server'
import { readIntegrationLibraryItemMetadata } from '../../../../../utils/integration-library-http.ts'
import type { IntegrationPrincipal } from '../../../../../utils/integration-auth.ts'

export default defineEventHandler((event) =>
  readIntegrationLibraryItemMetadata(
    event.req,
    event.context.integrationAuth as IntegrationPrincipal,
    event.context.params?.itemId ?? '',
    event.res.headers,
  ),
)
