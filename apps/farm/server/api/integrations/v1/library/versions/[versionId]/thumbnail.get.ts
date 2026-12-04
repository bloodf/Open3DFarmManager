import { defineEventHandler } from 'nuxt/server'
import { readIntegrationLibraryThumbnail } from '../../../../../../utils/integration-library-http.ts'
import type { IntegrationPrincipal } from '../../../../../../utils/integration-auth.ts'

export default defineEventHandler((event) =>
  readIntegrationLibraryThumbnail(
    event.req,
    event.context.integrationAuth as IntegrationPrincipal,
    event.context.params?.versionId ?? '',
    event.res.headers,
  ),
)
