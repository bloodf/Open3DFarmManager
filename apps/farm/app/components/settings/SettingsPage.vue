<script setup lang="ts">
// SPDX-License-Identifier: AGPL-3.0-or-later AND MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { sectionLinks } from '../../utils/orca-settings-page/sections'

// Shared frame of the account and network settings screens: one main
// landmark, one h1, the brand eyebrow and an optional intro, then the content.
const props = defineProps<{
  title: string
  /** Moves keyboard focus to the h1 when the page opens. */
  focusHeading?: boolean
}>()
const heading = ref<HTMLElement | null>(null)
const page = ref<HTMLElement | null>(null)
const sections = ref<{ id: string; label: string }[]>([])
let observer: MutationObserver | undefined

function readSections() {
  const headings = page.value?.querySelectorAll<HTMLElement>(
    '.settings-panel > h2[id]',
  )
  const next = sectionLinks(
    Array.from(headings ?? [], (element) => ({
      id: element.id,
      label: element.textContent ?? '',
    })),
  )
  if (JSON.stringify(next) !== JSON.stringify(sections.value))
    sections.value = next
}

function focusSection(id: string) {
  const target = document.getElementById(id)
  if (!target || !page.value?.contains(target)) return
  target.tabIndex = -1
  target.focus({ preventScroll: true })
}
onMounted(() => {
  if (props.focusHeading) heading.value?.focus()
  readSections()
  observer = new MutationObserver(readSections)
  if (page.value)
    observer.observe(page.value, {
      childList: true,
      subtree: true,
      characterData: true,
    })
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <main id="conteudo" ref="page" class="settings-page">
    <header class="page-header">
      <p class="eyebrow">Open3DFarmManager</p>
      <h1 ref="heading" :tabindex="focusHeading ? -1 : undefined">
        {{ title }}
      </h1>
      <p v-if="$slots.intro" class="intro"><slot name="intro" /></p>
    </header>
    <nav v-if="sections.length > 1" aria-label="Seções de configurações">
      <ul class="settings-sections">
        <li v-for="section in sections" :key="section.id">
          <a
            :href="`#${encodeURIComponent(section.id)}`"
            @click="focusSection(section.id)"
            >{{ section.label }}</a
          >
        </li>
      </ul>
    </nav>
    <slot />
  </main>
</template>

<style scoped>
.settings-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-4);
  align-content: start;
}
.settings-sections {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}
.settings-sections a:focus-visible {
  outline: var(--focus-ring-width) solid var(--color-focus-ring);
  outline-offset: var(--focus-ring-offset);
}
.page-header {
  display: grid;
  gap: var(--space-2);
}
.eyebrow {
  margin: 0;
  font-size: var(--font-size-sm);
  letter-spacing: 0.04em;
  color: var(--color-text-muted);
}
.page-header h1 {
  margin: 0;
  inline-size: fit-content;
  max-inline-size: 100%;
  overflow-wrap: anywhere;
}
.page-header h1:focus-visible {
  outline: var(--focus-ring-width) solid var(--color-focus-ring);
  outline-offset: var(--focus-ring-offset);
  border-radius: var(--radius-sm);
}
.intro {
  margin: 0;
  color: var(--color-text-muted);
}
/* Same bordered surface as the settings panels for the shared state cards. */
.settings-page :deep(.ui-card) {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-5);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  box-shadow: none;
}
.settings-page :deep(.ui-card > h2),
.settings-page :deep(.ui-card > h3) {
  margin: 0;
  font-size: var(--font-size-lg);
  line-height: var(--line-height-tight);
}
.settings-page :deep(.ui-card > p) {
  margin: 0;
}
.settings-page :deep(.stale) {
  border-radius: var(--radius-md);
}
.settings-page :deep(.stale p) {
  margin: 0;
}
@media (max-width: 30rem) {
  .settings-page :deep(.ui-card) {
    padding: var(--space-4);
  }
}
</style>
