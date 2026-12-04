import { defineEventHandler } from 'nuxt/server'
import { listIntegrationLibraryVersions } from '../../../../../utils/integration-library-http.ts'
import type { IntegrationPrincipal } from '../../../../../utils/integration-auth.ts'

export default defineEventHandler((event) =>
  listIntegrationLibraryVersions(
    event.req,
    event.context.integrationAuth as IntegrationPrincipal,
    event.context.params?.itemId ?? '',
    event.res.headers,
  ),
)
