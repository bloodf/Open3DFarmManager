// Catalog record for the Formlabs Form Studio 1.
//
// Build volume, pixel size, light source and connectivity are transcribed from
// the manufacturer product page and its printer comparison table: 20.0 × 12.5 ×
// 23.5 cm (5.9 L), MSLA technology, 6 mW/cm² from 28 LEDs with lens array and
// cooling, 35 μm pixel size with anti-aliasing for subpixel resolution, and
// "Wi-Fi, Ethernet, and USB-C 2.0 connectivity". The quick start guide
// documents the USB and Ethernet ports, the internet setup step and the PreForm
// print workflow.
//
// Protocol descriptions are evidence, not a declaration of Connector
// capabilities: the PreForm Local API device contract enumerates only the
// Generic Device, Fleet Control Printer Group, Form 4/4L, Form 3/3L, Fuse 1/1+
// and Form 2 device types, so Form Studio 1 has no documented Local API
// coverage, and the registered adapter excludes it. The published connectivity
// list does not imply a driver, a port or a control path. No hardware was
// contacted, so no capability is hardware-qualified.
import type { FleetModel } from '../fleet-catalog'

export const catalogEntry = {
  brand: 'Formlabs',
  model: 'Form Studio 1',
  kind: 'resin',
  specifications: '200 × 125 × 235 mm; 35 μm pixels; 28-LED backlight',
  network: 'Wi-Fi, Ethernet, USB-C',
  protocol:
    'PreForm workflow; model coverage in Local API and printer ports unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://formlabs.com/3d-printers/form-studio-1/',
    'https://formlabs.com/support/quick-start-guide-form-studio-1/',
    'https://developer.formlabs.com/api-reference/devices/',
  ],
  capabilities: [],
  temperatures: null,
} satisfies FleetModel
