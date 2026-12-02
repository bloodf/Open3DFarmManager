import { defineEventHandler } from 'nuxt/server'
import { deleteIntegrationLibraryVersion } from '../../../../../../../utils/integration-library-deletion-http.ts'
import type { IntegrationPrincipal } from '../../../../../../../utils/integration-auth.ts'

export default defineEventHandler((event) =>
  deleteIntegrationLibraryVersion(
    event.req,
    event.context.integrationAuth as IntegrationPrincipal,
    event.context.params?.itemId ?? '',
    event.context.params?.versionId ?? '',
    event.res.headers,
  ),
)
