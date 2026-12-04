import { describe, expect, it } from 'vitest'
import { fleetCatalog } from '../../apps/farm/app/utils/compatibility/fleet-catalog'
import { catalogEntry as anycubicM7MaxEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/anycubic-m7-max'
import { catalogEntry as anycubicM7ProEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/anycubic-m7-pro'
import { catalogEntry as anycubicMono4UltraEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/anycubic-mono-4-ultra'
import { catalogEntry as anycubicMonoM5sEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/anycubic-mono-m5s'
import { catalogEntry as anycubicPhotonM3MaxEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/anycubic-photon-m3-max'
import { catalogEntry as anycubicPhotonP1MaxEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/anycubic-photon-p1-max'
import { catalogEntry as crealityHalotMageProEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/creality-halot-mage-pro'
import { catalogEntry as crealityHalotMageSEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/creality-halot-mage-s'
import { catalogEntry as crealityHalotX1MaxEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/creality-halot-x1-max'
import { catalogEntry as crealityHalotX1Entry } from '../../apps/farm/app/utils/compatibility/catalog-models/creality-halot-x1'
import { catalogEntry as elegooJupiter2Entry } from '../../apps/farm/app/utils/compatibility/catalog-models/elegoo-jupiter-2'
import { catalogEntry as elegooMars3ProEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/elegoo-mars-3-pro'
import { catalogEntry as elegooMars4UltraEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/elegoo-mars-4-ultra'
import { catalogEntry as elegooMars5UltraEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/elegoo-mars-5-ultra'
import { catalogEntry as elegooSaturn2Entry } from '../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-2'
import { catalogEntry as elegooSaturn3UltraEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-3-ultra'
import { catalogEntry as elegooSaturn4Ultra16kEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-4-ultra-16k'
import { catalogEntry as elegooSaturn4UltraEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/elegoo-saturn-4-ultra'
import { catalogEntry as formlabsForm4Entry } from '../../apps/farm/app/utils/compatibility/catalog-models/formlabs-form-4'
import { catalogEntry as formlabsForm4lEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/formlabs-form-4l'
import { catalogEntry as formlabsFormStudio1Entry } from '../../apps/farm/app/utils/compatibility/catalog-models/formlabs-form-studio-1'
import { catalogEntry as phrozenMighty8kEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/phrozen-mighty-8k'
import { catalogEntry as phrozenMini8kSEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/phrozen-mini-8k-s'
import { catalogEntry as phrozenRevo14kEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/phrozen-revo-14k'
import { catalogEntry as phrozenRevo16kMaxEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/phrozen-revo-16k-max'
import { catalogEntry as phrozenRevo16kEntry } from '../../apps/farm/app/utils/compatibility/catalog-models/phrozen-revo-16k'
import { catalogEntry as snapmakerU1Entry } from '../../apps/farm/app/utils/compatibility/catalog-models/snapmaker-u1'

const importedEntries = [
  anycubicM7MaxEntry,
  anycubicM7ProEntry,
  anycubicMono4UltraEntry,
  anycubicMonoM5sEntry,
  anycubicPhotonM3MaxEntry,
  anycubicPhotonP1MaxEntry,
  crealityHalotMageProEntry,
  crealityHalotMageSEntry,
  crealityHalotX1MaxEntry,
  crealityHalotX1Entry,
  elegooJupiter2Entry,
  elegooMars3ProEntry,
  elegooMars4UltraEntry,
  elegooMars5UltraEntry,
  elegooSaturn2Entry,
  elegooSaturn3UltraEntry,
  elegooSaturn4Ultra16kEntry,
  elegooSaturn4UltraEntry,
  formlabsForm4Entry,
  formlabsForm4lEntry,
  formlabsFormStudio1Entry,
  phrozenMighty8kEntry,
  phrozenMini8kSEntry,
  phrozenRevo14kEntry,
  phrozenRevo16kMaxEntry,
  phrozenRevo16kEntry,
  snapmakerU1Entry,
]

describe('catalog model integration', () => {
  it('includes each imported record exactly once', () => {
    expect(importedEntries).toHaveLength(27)
    for (const entry of importedEntries) {
      const matches = fleetCatalog.filter(
        (item) => item.brand === entry.brand && item.model === entry.model,
      )
      expect(matches).toEqual([entry])
      expect(matches[0]).toBe(entry)
    }
  })

  it('preserves the public catalog identity order', () => {
    expect(fleetCatalog.map(({ brand, model }) => [brand, model])).toEqual([
      ['Bambu Lab', 'A1 mini'],
      ['Bambu Lab', 'A1'],
      ['Bambu Lab', 'A2L'],
      ['Bambu Lab', 'P1P'],
      ['Bambu Lab', 'P1S'],
      ['Bambu Lab', 'P2S'],
      ['Bambu Lab', 'X1'],
      ['Bambu Lab', 'X1 Carbon'],
      ['Bambu Lab', 'X1E'],
      ['Bambu Lab', 'X2D'],
      ['Bambu Lab', 'H2D'],
      ['Bambu Lab', 'H2D Pro'],
      ['Bambu Lab', 'H2S'],
      ['Bambu Lab', 'H2C'],
      ['Bambu Lab', 'H3C'],
      ['Creality', 'K3'],
      ['Creality', 'K2 Plus'],
      ['Creality', 'K2 Pro'],
      ['Creality', 'K2'],
      ['Creality', 'K2 SE 4C'],
      ['Creality', 'SPARKX i7'],
      ['Creality', 'Creality Hi'],
      ['Creality', 'K1C 2025'],
      ['Anycubic', 'Kobra X'],
      ['Anycubic', 'Kobra 4'],
      ['Anycubic', 'Kobra 3 Max V2'],
      ['Anycubic', 'Kobra S1 Max'],
      ['Anycubic', 'Photon P1 Max'],
      ['Snapmaker', 'U1'],
      ['Elegoo', 'Jupiter 2'],
      ['Elegoo', 'Saturn 4 Ultra 16K'],
      ['Elegoo', 'Saturn 4 Ultra'],
      ['Elegoo', 'Mars 5 Ultra'],
      ['Elegoo', 'Saturn 3 Ultra'],
      ['Elegoo', 'Mars 4 Ultra'],
      ['Elegoo', 'Saturn 2'],
      ['Elegoo', 'Mars 3 Pro'],
      ['Anycubic', 'Photon Mono M7 Max'],
      ['Anycubic', 'Photon Mono M7 Pro'],
      ['Anycubic', 'Photon Mono 4 Ultra'],
      ['Anycubic', 'Photon Mono M5s'],
      ['Anycubic', 'Photon M3 Max'],
      ['Creality', 'HALOT-X1 Max'],
      ['Creality', 'HALOT-X1'],
      ['Creality', 'HALOT-MAGE S'],
      ['Creality', 'HALOT-MAGE PRO'],
      ['Phrozen', 'Sonic Mighty Revo 16K MAX'],
      ['Phrozen', 'Sonic Mighty Revo 16K'],
      ['Phrozen', 'Sonic Mighty Revo 14K'],
      ['Phrozen', 'Sonic Mini 8K S'],
      ['Phrozen', 'Sonic Mighty 8K'],
      ['Formlabs', 'Form Studio 1'],
      ['Formlabs', 'Form 4L'],
      ['Formlabs', 'Form 4'],
    ])
  })
})
