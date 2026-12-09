import { defineEventHandler } from 'nuxt/server'
import { integrationProblem } from '../../../../../utils/integration-auth-http.ts'
import {
  integrationAuthPool,
  integrationAuthRuntime,
} from '../../../../../utils/integration-auth-runtime.ts'
import type { IntegrationPrincipal } from '../../../../../utils/integration-auth.ts'
import {
  createCameraSnapshotHandler,
  type CameraSnapshotProvider,
} from '../../../../../utils/integration-camera-snapshot.ts'
import { cameraEnabled } from '../../../../../utils/integration-telemetry-camera.ts'

const unavailableSnapshotProvider: CameraSnapshotProvider = {
  async capture() {
    return null
  },
}

export default defineEventHandler(async (event) => {
  const headers = event.res.headers
  headers.set('cache-control', 'no-store')
  try {
    const auth = integrationAuthRuntime()
    if (!auth.store.readPrinter)
      return integrationProblem('service-unavailable', headers)

    const readPrinter = auth.store.readPrinter.bind(auth.store)
    const handleSnapshot = createCameraSnapshotHandler({
      readPrinter,
      isCameraEnabled: (printer) =>
        cameraEnabled(integrationAuthPool(), printer),
      snapshotProvider: unavailableSnapshotProvider,
    })

    return await handleSnapshot({
      request: event.req,
      principal: event.context.integrationAuth as
        IntegrationPrincipal | undefined,
      printerId: event.context.params?.id ?? '',
      headers,
    })
  } catch {
    return integrationProblem('service-unavailable', headers)
  }
})
