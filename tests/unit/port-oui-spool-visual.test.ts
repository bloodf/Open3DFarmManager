// SPDX-License-Identifier: AGPL-3.0-or-later
// Server renders of the OuiSpool port. The filament colours are made up.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../helpers/render-farm-component.ts'

const spool = (props: Record<string, unknown>) =>
  renderFarmComponent('../spool-art/FarmSpool.vue', props)

const source = (path: string) =>
  readFileSync(new URL(`../../apps/farm/${path}`, import.meta.url), 'utf8')

describe('dark filament on the dark reel', () => {
  it('marks black and charcoal filament that is still on the reel', async () => {
    for (const props of [
      { color: '#000000', fraction: 1 },
      { color: '#2B2B2B', fraction: 0.5 },
      { color: ' #101010FF ', fraction: 0.5 },
      { color: '#000000', fraction: 0.001 },
      { colors: ['#111111'], fraction: 0.5 },
      // Unknown amount: the full reel is drawn, so it needs the rim too.
      { color: '#000000', fraction: null },
    ]) {
      const html = await spool(props)
      expect(html, JSON.stringify(props)).toContain('data-dark="true"')
      expect(html).toContain('-fio.webp')
    }
  })

  it('does not mark light, mid, missing or unreadable colours', async () => {
    for (const color of [
      '#FFFFFF',
      '#3C3C3C',
      '#C0392B',
      null,
      '',
      'black',
      'var(--ops-idle)',
    ]) {
      const html = await spool({ color, fraction: 0.5 })
      expect(html, String(color)).not.toContain('data-dark')
    }
  })

  it('weighs the channels by how bright they look', async () => {
    // Pure blue looks dark; pure green does not.
    expect(await spool({ color: '#0000FF', fraction: 1 })).toContain(
      'data-dark="true"',
    )
    expect(await spool({ color: '#00FF00', fraction: 1 })).not.toContain(
      'data-dark',
    )
  })

  it('does not mark a multi-colour filament, even with only dark colours', async () => {
    const html = await spool({ colors: ['#000000', '#111111'], fraction: 1 })
    expect(html).not.toContain('data-dark')
    expect(html).toContain('linear-gradient(90deg')
  })

  it('does not mark an empty reel, which has no filament', async () => {
    const html = await spool({ color: '#000000', fraction: 0 })
    expect(html).toContain('data-level="8"')
    expect(html).not.toContain('data-dark')
    expect(html).not.toContain('-fio.webp')
  })

  it('reaches the slot card that pages use', async () => {
    const html = await renderFarmComponent('../spool-art/FarmSlot.vue', {
      label: 'AMS 1 · A1',
      material: 'PLA',
      color: '#000000',
      printerPercent: 40,
    })
    expect(html).toContain('data-dark="true"')
  })

  it('styles the rim for both dark theme selectors', () => {
    const css = source('app/components/spool-art/FarmSpool.vue').replace(
      /\s+/g,
      ' ',
    )
    for (const theme of [
      "[data-theme='dark']",
      ":root:not([data-theme='light'])",
    ])
      for (const part of ['body', 'wind'])
        expect(css).toContain(
          `${theme} .farm-spool[data-dark] .farm-spool-${part} {`,
        )
  })
})

describe('artwork provenance', () => {
  it('keeps the licence next to the copied renders', () => {
    const licence = source('public/spool-art/LICENSE.txt')
    expect(licence).toContain(
      'Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723:src/assets/spool',
    )
    expect(licence).toContain('Copyright (c) 2026 bloodf')
    expect(licence).toContain('Permission is hereby granted')
  })
})
