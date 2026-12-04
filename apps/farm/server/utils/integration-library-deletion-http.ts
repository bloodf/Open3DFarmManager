import type { IntegrationPrincipal } from './integration-auth.ts'
import { integrationProblem, readText } from './integration-auth-http.ts'
import { integrationLibraryDeletionRuntime } from './integration-jobs-runtime.ts'

/**
 * DELETE /library/items/{itemId}/versions/{versionId}. No query and no body: a soft delete
 * answers 204 with an empty, uncached body. The service authorizes the
 * version's farm before anything is changed.
 */
export async function deleteIntegrationLibraryVersion(
  request: Request,
  principal: IntegrationPrincipal,
  itemId: string,
  versionId: string,
  headers?: HeadersInit,
) {
  if (new URL(request.url).search)
    return integrationProblem('invalid-request', headers)
  // A server may expose an empty stream for a bodiless DELETE, so read it:
  // any byte, or a body that cannot be read, is refused.
  try {
    await readText(request, 0)
  } catch {
    return integrationProblem('invalid-request', headers)
  }
  try {
    const { service } = await integrationLibraryDeletionRuntime()
    const result = await service.delete(
      principal,
      itemId.toLowerCase(),
      versionId.toLowerCase(),
    )
    if (!result.ok) return integrationProblem(result.problem, headers)
    const responseHeaders = new Headers(headers)
    responseHeaders.set('cache-control', 'no-store')
    return new Response(null, { status: 204, headers: responseHeaders })
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
}
