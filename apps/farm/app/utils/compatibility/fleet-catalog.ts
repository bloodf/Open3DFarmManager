import { catalogEntry as anycubicM7MaxEntry } from './catalog-models/anycubic-m7-max'
import { catalogEntry as anycubicM7ProEntry } from './catalog-models/anycubic-m7-pro'
import { catalogEntry as anycubicMono4UltraEntry } from './catalog-models/anycubic-mono-4-ultra'
import { catalogEntry as anycubicMonoM5sEntry } from './catalog-models/anycubic-mono-m5s'
import { catalogEntry as anycubicPhotonM3MaxEntry } from './catalog-models/anycubic-photon-m3-max'
import { catalogEntry as anycubicPhotonP1MaxEntry } from './catalog-models/anycubic-photon-p1-max'
import { catalogEntry as crealityHalotMageProEntry } from './catalog-models/creality-halot-mage-pro'
import { catalogEntry as crealityHalotMageSEntry } from './catalog-models/creality-halot-mage-s'
import { catalogEntry as crealityHalotX1MaxEntry } from './catalog-models/creality-halot-x1-max'
import { catalogEntry as crealityHalotX1Entry } from './catalog-models/creality-halot-x1'
import { catalogEntry as elegooJupiter2Entry } from './catalog-models/elegoo-jupiter-2'
import { catalogEntry as elegooMars3ProEntry } from './catalog-models/elegoo-mars-3-pro'
import { catalogEntry as elegooMars4UltraEntry } from './catalog-models/elegoo-mars-4-ultra'
import { catalogEntry as elegooMars5UltraEntry } from './catalog-models/elegoo-mars-5-ultra'
import { catalogEntry as elegooSaturn2Entry } from './catalog-models/elegoo-saturn-2'
import { catalogEntry as elegooSaturn3UltraEntry } from './catalog-models/elegoo-saturn-3-ultra'
import { catalogEntry as elegooSaturn4Ultra16kEntry } from './catalog-models/elegoo-saturn-4-ultra-16k'
import { catalogEntry as elegooSaturn4UltraEntry } from './catalog-models/elegoo-saturn-4-ultra'
import { catalogEntry as formlabsForm4Entry } from './catalog-models/formlabs-form-4'
import { catalogEntry as formlabsForm4lEntry } from './catalog-models/formlabs-form-4l'
import { catalogEntry as formlabsFormStudio1Entry } from './catalog-models/formlabs-form-studio-1'
import { catalogEntry as phrozenMighty8kEntry } from './catalog-models/phrozen-mighty-8k'
import { catalogEntry as phrozenMini8kSEntry } from './catalog-models/phrozen-mini-8k-s'
import { catalogEntry as phrozenRevo14kEntry } from './catalog-models/phrozen-revo-14k'
import { catalogEntry as phrozenRevo16kMaxEntry } from './catalog-models/phrozen-revo-16k-max'
import { catalogEntry as phrozenRevo16kEntry } from './catalog-models/phrozen-revo-16k'
import { catalogEntry as snapmakerU1Entry } from './catalog-models/snapmaker-u1'

// Specifications and source URLs transcribed from docs/fullfarmmanager/catalog-{fdm,resin}.md.
// Protocol descriptions are evidence, not a declaration of Connector capabilities.
export type EvidenceGrade =
  'hardware-qualified' | 'documented' | 'spec-derived' | 'unverified'

export interface FleetModel {
  brand: string
  model: string
  kind: 'fdm' | 'resin'
  specifications: string
  temperatures: string | null
  network: string
  protocol: string
  grade: EvidenceGrade
  protocolGrade: EvidenceGrade
  sources: string[]
  capabilities: { name: string; grade: EvidenceGrade; sources: string[] }[]
}

export const fleetCatalog: readonly FleetModel[] = [
  {
    brand: 'Bambu Lab',
    model: 'A1 mini',
    kind: 'fdm',
    specifications: '180 × 180 × 180',
    network: 'Wi-Fi 2.4 GHz; no Ethernet listed',
    protocol:
      'B1 ports; LAN Only and Developer Mode under "A series" (B2, B3); B4 authorization',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://store.bblcdn.com/6cddc28fcb5a4a34975cfc7a23c83491.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 80',
  },
  {
    brand: 'Bambu Lab',
    model: 'A1',
    kind: 'fdm',
    specifications: '256 × 256 × 256',
    network: 'unverified (store spec table has no connectivity row)',
    protocol: 'B1; "A series" (B2, B3); B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://us.store.bambulab.com/products/a1',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Bambu Lab',
    model: 'A2L',
    kind: 'fdm',
    specifications: '330 × 320 × 325',
    network: 'Wi-Fi 2.4 GHz (802.11 b/g/n); Ethernet not available',
    protocol: 'B1; "A series" (B2, B3); A2L not named on those pages; B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://store.bblcdn.com/s7/mqxkp/c59dc3c5d00e4c8284872e2304018c4f/npdf.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 80',
  },
  {
    brand: 'Bambu Lab',
    model: 'P1P',
    kind: 'fdm',
    specifications: '256 × 256 × 256',
    network: 'Wi-Fi, Bluetooth, Bambu-Bus; bands not stated',
    protocol: 'B1; "P1P/P1S" LAN Only (B2), "P series" Developer Mode (B3); B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://public-cdn.bambulab.com/store/bambulab-P1P-tech-specs.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Bambu Lab',
    model: 'P1S',
    kind: 'fdm',
    specifications: '256 × 256 × 256',
    network: 'Wi-Fi, Bluetooth, Bambu-Bus; bands not stated',
    protocol: 'B1; "P1P/P1S" (B2), "P series" (B3); B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://store.bblcdn.com/s7/default/9e9c1948dd61491199a52c3f1497b9c7/bambu-lab-P1S-tech-specs.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Bambu Lab',
    model: 'P2S',
    kind: 'fdm',
    specifications: '256 × 256 × 256',
    network: 'Dual-band Wi-Fi (802.11 a/b/g/n); Ethernet not available',
    protocol: 'B1; "P2S" named in B2 and B3; B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://store.bblcdn.com/s7/default/2d1a01cd2dca425eb071ccc28c26c9fa/spec.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 110',
  },
  {
    brand: 'Bambu Lab',
    model: 'X1',
    kind: 'fdm',
    specifications: '256 × 256 × 256',
    network: 'unverified (quick start guide states no interface)',
    protocol: 'B1; "X series" (B2, B3), microSD needed for LAN print; B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://cdn1.bambulab.com/documentation/Quick%20Start%20Guide%20for%20X1%26X1-Carbon-v1.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 110 at 220 V; 120 at 110 V',
  },
  {
    brand: 'Bambu Lab',
    model: 'X1 Carbon',
    kind: 'fdm',
    specifications: '256 × 256 × 256',
    network: 'Wi-Fi, Bambu-Bus; bands not stated',
    protocol: 'B1; "X series" (B2, B3), microSD needed for LAN print; B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://public-cdn.bambulab.com/store/bambulab-X1-carbon-tech-specs.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 110 at 220 V; 120 at 110 V',
  },
  {
    brand: 'Bambu Lab',
    model: 'X1E',
    kind: 'fdm',
    specifications: '256 × 256 × 256',
    network: 'Wi-Fi 2.4 GHz and Ethernet; 802.1X; network kill switch',
    protocol: 'B1; "X series" (B2, B3); B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://cdn1.bambulab.com/x1e/spec/X1E%20Spec%28EN%29.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '320 / 110 at 220 V; 120 at 110 V',
  },
  {
    brand: 'Bambu Lab',
    model: 'X2D',
    kind: 'fdm',
    specifications:
      '256 × 256 × 260 main; 235.5 × 256 × 256 auxiliary and dual',
    network: 'Dual-band Wi-Fi (802.11 a/b/g/n); Ethernet not available',
    protocol: 'B1; "X series" (B2, B3); X2D not named on those pages; B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://store.bblcdn.com/s7/default/9e5a2e55561347cba2838a0c98c15ace/X2D_spec.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '300 / 120',
  },
  {
    brand: 'Bambu Lab',
    model: 'H2D',
    kind: 'fdm',
    specifications: '325 × 320 × 325 single; 300 × 320 × 325 dual',
    network: 'Wi-Fi 2.4/5 GHz; Ethernet not in the spec sheet',
    protocol: 'B1; "H series" (B2), "H2 Series" (B3); B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://store.bblcdn.com/4731f4c55a/e8f62a86f5f24c42a764d3d528303526/TDS.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '350 / 120',
  },
  {
    brand: 'Bambu Lab',
    model: 'H2D Pro',
    kind: 'fdm',
    specifications: 'unverified (official tech-spec page refused fetch, 403)',
    network: 'Ethernet 100BASE-TX; Wi-Fi incl. 5.8 GHz; WPA2-Ent.',
    protocol: 'B1; "H series" (B2), "H2 Series" (B3); B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://wiki.bambulab.com/en/h2/manual/h2d-pro-faq',
      'https://us.store.bambulab.com/products/h2d-pro',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '350 / unverified',
  },
  {
    brand: 'Bambu Lab',
    model: 'H2S',
    kind: 'fdm',
    specifications: '340 × 320 × 340',
    network: 'Wi-Fi 2.4/5 GHz (802.11 a/b/g/n); Ethernet not available',
    protocol:
      'B1; "H series" (B2), "H2 Series" (B3); Developer Mode is not allowed with laser or cutting functions; B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://store.bblcdn.com/s7/default/3f91ec86de1a4ce28fe8fb660b95cd3e/h2s.pdf',
      'https://us.store.bambulab.com/products/h2s',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '350 / 120',
  },
  {
    brand: 'Bambu Lab',
    model: 'H2C',
    kind: 'fdm',
    specifications: '305 × 320 × 325 single; 300 × 320 × 325 dual',
    network: 'Wi-Fi 2.4/5 GHz (802.11 a/b/g/n); Ethernet not available',
    protocol: 'B1; "H series" (B2), "H2 Series" (B3); B4',
    grade: 'documented',
    protocolGrade: 'spec-derived',
    sources: [
      'https://store.bblcdn.com/s7/default/d741f5a073c94245885065ff89a0b2da/H2C_Spec.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '350 / 120',
  },
  {
    brand: 'Bambu Lab',
    model: 'H3C',
    kind: 'fdm',
    specifications: '330 × 320 × 325',
    network: 'Wi-Fi 6 (802.11 a/b/g/n/ac/ax); Ethernet not available',
    protocol:
      'B1; "H series" LAN Only (B2); Developer Mode unverified because B3 names only "H2 Series"; B4',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://store.bblcdn.com/s7/qmpte/a236ce1320084bc1921ab2b66a0942c4/H3CC_Spec.pdf',
      'https://wiki.bambulab.com/en/general/printer-network-ports',
    ],
    capabilities: [],
    temperatures: '350 / 120',
  },
  {
    brand: 'Creality',
    model: 'K3',
    kind: 'fdm',
    specifications: '260 × 260 × 260',
    network: 'Wi-Fi 2.4 GHz; no Ethernet listed',
    protocol:
      'C1 client behavior; root access listed; LAN mode, Moonraker and ports for this model unverified; LAN camera path unknown (C2)',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://store.creality.com/products/k3-multi-material-multicolor-3d-printer',
      'https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/src/slic3r/GUI/print_manage/AppUtils.cpp#L349-L352',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Creality',
    model: 'K2 Plus',
    kind: 'fdm',
    specifications: '350 × 350 × 350',
    network: 'Wi-Fi 2.4/5 GHz; Ethernet (RJ45)',
    protocol:
      'C1 client behavior; root access listed; Moonraker and ports unverified; LAN camera path unknown (C2)',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://www.creality.com/products/k2-series-3d-printer',
      'https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/src/slic3r/GUI/print_manage/AppUtils.cpp#L349-L352',
    ],
    capabilities: [],
    temperatures: '350 / 120',
  },
  {
    brand: 'Creality',
    model: 'K2 Pro',
    kind: 'fdm',
    specifications: '300 × 300 × 300',
    network: 'Wi-Fi 2.4 GHz; Ethernet (RJ45)',
    protocol:
      'C1 client behavior; root access listed; Moonraker and ports unverified; LAN camera path unknown (C2)',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://www.creality.com/products/k2-series-3d-printer',
      'https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/src/slic3r/GUI/print_manage/AppUtils.cpp#L349-L352',
    ],
    capabilities: [],
    temperatures: '300 / 110',
  },
  {
    brand: 'Creality',
    model: 'K2',
    kind: 'fdm',
    specifications: '260 × 260 × 260',
    network: 'Wi-Fi 2.4 GHz; no RJ45',
    protocol:
      'C1 client behavior; root access listed; Moonraker and ports unverified; LAN camera path unknown (C2)',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://www.creality.com/products/k2-series-3d-printer',
      'https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/src/slic3r/GUI/print_manage/AppUtils.cpp#L349-L352',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Creality',
    model: 'K2 SE 4C',
    kind: 'fdm',
    specifications: '220 × 215 × 245',
    network: 'Wi-Fi 2.4 GHz; no Ethernet listed',
    protocol:
      '"Multi-Printer Control via LAN"; root access with Fluidd; C1 client behavior; Fluidd/Moonraker ports unverified; LAN camera path unknown (C2)',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://www.creality.com/products/k2-se',
      'https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/src/slic3r/GUI/print_manage/AppUtils.cpp#L349-L352',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Creality',
    model: 'SPARKX i7',
    kind: 'fdm',
    specifications: '260 × 260 × 255',
    network: 'Wi-Fi 2.4 GHz; no Ethernet listed',
    protocol:
      'Fluidd, Moonraker and SSH (C3); C1 client behavior; Moonraker port unverified; LAN camera path unknown (C2)',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://www.creality.com/products/sparkx-i7',
      'https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/src/slic3r/GUI/print_manage/AppUtils.cpp#L349-L352',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Creality',
    model: 'Creality Hi',
    kind: 'fdm',
    specifications: '260 × 260 × 300',
    network: 'Wi-Fi (USB drive/Wi-Fi transfer); Ethernet unverified',
    protocol:
      '"Multi-printer Control via LAN"; root access and Fluidd; official Hi_Klipper; ports unverified; LAN camera path unknown (C2)',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://www.creality.com/products/creality-hi-combo',
      'https://github.com/CrealityOfficial/Hi_Klipper',
      'https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/src/slic3r/GUI/print_manage/AppUtils.cpp#L349-L352',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Creality',
    model: 'K1C 2025',
    kind: 'fdm',
    specifications: '220 × 220 × 250',
    network: 'unverified (manual lists transfer modes, not interfaces)',
    protocol:
      'LAN printing documented (bind by IP in Creality Print); C1 describes the client; model-specific ports unverified; LAN camera path unknown (C2)',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://wiki.creality.com/products/fully-enclosed/k1c-2025/%E5%A4%9A%E8%AF%AD%E7%A7%8D%E8%AF%B4%E6%98%8E%E4%B9%A6/k1c-sm-001_user_manual%28en%29.pdf',
      'https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/src/slic3r/GUI/print_manage/AppUtils.cpp#L349-L352',
    ],
    capabilities: [],
    temperatures: '300 / 100',
  },
  {
    brand: 'Anycubic',
    model: 'Kobra X',
    kind: 'fdm',
    specifications: '260 × 260 × 260',
    network: 'unverified (store pages returned HTTP 429)',
    protocol:
      'LAN Mode documented (A1), cloud off while enabled; ports not published by Anycubic, so unverified',
    grade: 'hardware-qualified',
    protocolGrade: 'unverified',
    sources: [
      'https://store.anycubic.com/collections/kobra-series',
      'https://github.com/bloodf/Open3DFarmManager/blob/main/docs/hardware-reports/2026-11-21-anycubic-kobra-x-native.json',
    ],
    capabilities: [],
    temperatures: '300 / unverified',
  },
  {
    brand: 'Anycubic',
    model: 'Kobra 4',
    kind: 'fdm',
    specifications: '260 × 260 × 260',
    network: 'Wi-Fi 2.4/5 GHz',
    protocol:
      'LAN Mode documented for Kobra 4 in Combo documentation (Kobra 4 LAN guide); ports unverified',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://wiki.anycubic.com/k4/Kobra%204%20Combo%20%E7%94%A8%E6%88%B7%E6%89%8B%E5%86%8C-EN-20260407.pdf',
      'https://wiki.anycubic.com/en/fdm-3d-printer/kobra-4-combo/lan-connection-guide',
    ],
    capabilities: [],
    temperatures: 'unverified / 100',
  },
  {
    brand: 'Anycubic',
    model: 'Kobra 3 Max V2',
    kind: 'fdm',
    specifications: '420 × 420 × 500',
    network: 'unverified (store page returned HTTP 429)',
    protocol: 'The Kobra 3 series LAN guide does not name Max V2; unverified',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://store.anycubic.com/products/kobra-3-max-v2-3d-printer',
      'https://wiki.anycubic.com/en/fdm-3d-printer/kobra-3-combo/kobra-3-series-lan-connection-guide',
    ],
    capabilities: [],
    temperatures: '300 / 90',
  },
  {
    brand: 'Anycubic',
    model: 'Kobra S1 Max',
    kind: 'fdm',
    specifications: '350 × 350 × 350',
    network: 'Wi-Fi 2.4/5 GHz',
    protocol:
      'The Kobra S1 series LAN guide does not name S1 Max; ports unverified',
    grade: 'documented',
    protocolGrade: 'unverified',
    sources: [
      'https://wiki.anycubic.com/M02010206-Kobra%20S1%20Max%E7%94%A8%E6%88%B7%E6%89%8B%E5%86%8C-EN-260106.pdf',
      'https://wiki.anycubic.com/en/fdm-3d-printer/kobra-s1/lan-connection-guide',
    ],
    capabilities: [],
    temperatures: '350 / 120',
  },
  anycubicPhotonP1MaxEntry,
  snapmakerU1Entry,
  elegooJupiter2Entry,
  elegooSaturn4Ultra16kEntry,
  elegooSaturn4UltraEntry,
  elegooMars5UltraEntry,
  elegooSaturn3UltraEntry,
  elegooMars4UltraEntry,
  elegooSaturn2Entry,
  elegooMars3ProEntry,
  anycubicM7MaxEntry,
  anycubicM7ProEntry,
  anycubicMono4UltraEntry,
  anycubicMonoM5sEntry,
  anycubicPhotonM3MaxEntry,
  crealityHalotX1MaxEntry,
  crealityHalotX1Entry,
  crealityHalotMageSEntry,
  crealityHalotMageProEntry,
  phrozenRevo16kMaxEntry,
  phrozenRevo16kEntry,
  phrozenRevo14kEntry,
  phrozenMini8kSEntry,
  phrozenMighty8kEntry,
  formlabsFormStudio1Entry,
  formlabsForm4lEntry,
  formlabsForm4Entry,
]
