import { defineEventHandler } from 'nuxt/server'
import { integrationProblem } from '../../../../../utils/integration-auth-http.ts'
import { integrationJobsRuntime } from '../../../../../utils/integration-jobs-runtime.ts'
import { getPrinterHeldQueueRequest } from '../../../../../utils/integration-jobs-http.ts'
import type { IntegrationPrincipal } from '../../../../../utils/integration-auth.ts'

export default defineEventHandler(async (event) => {
  const headers = event.res.headers
  const principal = event.context.integrationAuth as IntegrationPrincipal
  try {
    const service = (await integrationJobsRuntime()).service
    return getPrinterHeldQueueRequest(
      event.req,
      principal,
      event.context.params?.id ?? '',
      service,
      headers,
    )
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
})
