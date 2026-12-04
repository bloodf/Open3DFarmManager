// Snapmaker U1 record for the reviewed fleet catalog.
//
// Evidence comes from Snapmaker's own specification page and from Snapmaker's
// open-source repositories for the U1. Grades describe published evidence
// only: no entry here is `hardware-qualified`, and none of them declares a
// Connector capability or enables a command. The U1's product-level capability
// grades live in `../klipper.ts`; the read-only hardware reports cover the
// generic Klipper + Moonraker entry, not this model.
import type { FleetModel } from '../fleet-catalog'

const specs = 'https://www.snapmaker.com/snapmaker-u1/specs'
const klipper = 'https://github.com/Snapmaker/u1-klipper'
const moonraker = 'https://github.com/Snapmaker/u1-moonraker'
const moonrakerConfig =
  'https://github.com/Snapmaker/u1-moonraker/blob/ed7b3752a9a938c87ee086f3b7b21a9352a2a0c9/lava/moonraker.conf'
const fluidd = 'https://github.com/Snapmaker/u1-fluidd'

export const catalogEntry: FleetModel = {
  brand: 'Snapmaker',
  model: 'U1',
  kind: 'fdm',
  specifications: '270 × 270 × 270',
  temperatures: '300 / 100',
  network: 'Wi-Fi 2.4 GHz (802.11 b/g/n); no Ethernet listed',
  protocol:
    'Klipper firmware; official u1-moonraker config sets Moonraker HTTP/WebSocket 7125 (S1); u1-fluidd exists',
  grade: 'documented',
  protocolGrade: 'spec-derived',
  sources: [specs, klipper, moonraker, moonrakerConfig, fluidd],
  capabilities: [
    // The official "klipper firmware for Snapmaker U1" repository states the
    // firmware the printer runs.
    { name: 'Klipper firmware', grade: 'documented', sources: [klipper] },
    // The port comes from the published printer-side configuration, not from a
    // prose statement, so it stays spec-derived.
    {
      name: 'Moonraker API on TCP port 7125',
      grade: 'spec-derived',
      sources: [moonraker, moonrakerConfig],
    },
    { name: 'Fluidd web interface', grade: 'documented', sources: [fluidd] },
    // Build volume, four toolheads and the chamber camera are published on the
    // official specification page.
    { name: 'Four toolheads', grade: 'documented', sources: [specs] },
    { name: 'Built-in chamber camera', grade: 'documented', sources: [specs] },
  ],
}
