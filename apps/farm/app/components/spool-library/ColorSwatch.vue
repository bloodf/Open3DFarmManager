<!-- SPDX-License-Identifier: MIT -->
<!-- Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723 -->
<script setup lang="ts">
import { computed } from 'vue'
import { filamentColorLabel } from '../../utils/spool-library-format.ts'
import { swatchPaint } from '../../utils/orca-material-swatch/paint.ts'
import type { FilamentItem } from '../../utils/spool-library-types.ts'

const props = defineProps<{
  filament: Pick<
    FilamentItem,
    'color_hex' | 'multi_color_hexes' | 'multi_color_direction' | 'name'
  >
  showLabel?: boolean
}>()

const background = computed(() => swatchPaint(props.filament))
const label = computed(() => filamentColorLabel(props.filament))
</script>

<template>
  <span class="swatch-wrap">
    <span
      class="swatch"
      :class="{ empty: !background }"
      :aria-hidden="showLabel !== false ? true : undefined"
      :role="showLabel === false ? 'img' : undefined"
      :aria-label="showLabel === false ? label : undefined"
      :style="background ? { background } : undefined"
    />
    <span v-if="showLabel !== false" class="swatch-label">
      <span v-if="filament.name">{{ filament.name }} · </span>{{ label }}
    </span>
  </span>
</template>

<style scoped>
.swatch-wrap {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  max-width: 100%;
}
.swatch {
  flex: none;
  inline-size: 1.125rem;
  block-size: 1.125rem;
  border-radius: 999px;
  border: 1px solid var(--color-text-muted);
}
.swatch.empty {
  background: repeating-linear-gradient(
    135deg,
    transparent 0 2px,
    color-mix(in srgb, var(--color-text-muted) 60%, transparent) 2px 3px
  );
}
.swatch-label {
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
</style>
