import type { z } from 'zod'
import type { PrinterDetailStreamUpdate } from '../../../../packages/farm-protocol/src/printer-detail-stream.ts'

type Detail = z.infer<typeof PrinterDetailStreamUpdate>['detail']

/** Readings are observations only. The stream does not report targets. */
export function outputFeedback(detail: Detail | undefined) {
  return {
    fans: detail?.fans?.map(({ name }) => name),
    leds: detail?.lights?.map(({ name }) => name),
    pins: detail?.outputs?.map(({ name }) => name),
    readings: {
      fan: Object.fromEntries(
        (detail?.fans ?? []).map(({ name, speed }) => [
          name,
          { current: speed * 100 },
        ]),
      ),
      pin: Object.fromEntries(
        (detail?.outputs ?? []).map(({ name, value }) => [
          name,
          { current: value * 100 },
        ]),
      ),
    },
  }
}
