import type { FleetModel } from '../fleet-catalog'

/**
 * Anycubic Photon Mono 4 Ultra.
 *
 * Vendor sources re-read on 2026-12-04. The official manuals are image-only
 * PDFs, so every value below was read from the rendered pages:
 *
 * - "Photon Mono 4 Ultra User Manual", page 7 "Technical Specification":
 *   build volume 153.4 mm(L) x 87 mm(W) x 165 mm(H); LCD screen "7 inch 10K";
 *   light source "COB light"; XY resolution 9024*5120; connectivity
 *   "USB Drive, WLAN"; WLAN frequency range "2.4 G (2.400~2.4835 GHz)" with
 *   AP, STA and AP+STA work modes. Page 16 "Start Printing" documents the file
 *   workflow: Anycubic Photon Workshop slices the model and the included USB
 *   drive carries the file. Its screenshot names the preset printer
 *   "Anycubic Photon Mono 4 Ultra".
 * - "Anycubic Photon Workshop" manual, page 40 "Export Sliced File" documents
 *   "Remote Print": send the sliced file to the printer and start printing,
 *   with the job remotely controlled by Anycubic Photon Workshop or the app.
 *   Its page 12 "Machine Configuration Management" lists the printer presets.
 *
 * The 17 x 17 um XY pixel pitch is spec-derived: the manual prints the pixel
 * count and the build volume but not the pitch, and 153.4 mm / 9024 px =
 * 17.00 um while 87 mm / 5120 px = 16.99 um.
 *
 * The WLAN label establishes network hardware only. No vendor source documents
 * a printer-side wire protocol, port or API for this model, and no hardware
 * run exists, so the protocol stays unverified and no capability is claimed.
 */
export const catalogEntry: FleetModel = {
  brand: 'Anycubic',
  model: 'Photon Mono 4 Ultra',
  kind: 'resin',
  specifications:
    '153.4 × 87 × 165 mm; 17 × 17 μm XY (7-inch 10K LCD, 9024 × 5120 px); COB light',
  temperatures: null,
  network: 'Wi-Fi 2.4 GHz (2.400-2.4835 GHz); USB drive',
  protocol:
    'Anycubic Photon Workshop preset for this model and Remote Print workflow documented; wire protocol/ports unverified',
  grade: 'documented',
  protocolGrade: 'unverified',
  sources: [
    'https://wiki.anycubic.com/mono-4-ultra/photon_mono_4_ultra-en-v0.0.2.pdf',
    'https://wiki.anycubic.com/photon-p1/%E5%88%87%E7%89%87%E8%BD%AF%E4%BB%B6/Anycubic%20Photon%20Workshop-EN-V1.0.0.pdf',
  ],
  capabilities: [],
}
