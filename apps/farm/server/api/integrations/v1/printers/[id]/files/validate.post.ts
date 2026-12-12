import { defineEventHandler } from 'nuxt/server'
import { integrationProblem } from '../../../../../../utils/integration-auth-http.ts'
import { integrationAuthRuntime } from '../../../../../../utils/integration-auth-runtime.ts'
import type { IntegrationPrincipal } from '../../../../../../utils/integration-auth.ts'
import { validateIntegrationPrinterFileRequest } from '../../../../../../utils/integration-printer-file-validation-http.ts'

export default defineEventHandler(async (event) => {
  const headers = event.res.headers
  try {
    const store = integrationAuthRuntime().store
    if (!store.readPrinter)
      return integrationProblem('service-unavailable', headers)
    return await validateIntegrationPrinterFileRequest(
      event.req,
      event.context.integrationAuth as IntegrationPrincipal,
      event.context.params?.id ?? '',
      { readPrinter: (id) => store.readPrinter!(id) },
      headers,
    )
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
})
