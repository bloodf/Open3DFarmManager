<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { computed, useId } from 'vue'
import type { U1TopView } from '../../../../../packages/shared/src/orca-u1/u1-top-view.ts'

const props = defineProps<{
  geometry: U1TopView
  tools: readonly number[]
}>()
const titleId = useId()
const geometryByTool = computed(() => {
  const { w, h, runs } = props.geometry
  const encoded = atob(runs)
  const paths = new Map(props.tools.map((tool) => [tool, [] as string[]]))
  let index = 0
  // Source quads encode length, tool, height and tool mask, starting at y0.
  for (let offset = 0; offset < encoded.length; offset += 4) {
    const count = encoded.charCodeAt(offset)
    const tool = encoded.charCodeAt(offset + 1)
    const height = encoded.charCodeAt(offset + 2)
    const end = index + count
    if (height === 0) {
      index = end
      continue
    }
    const path = paths.get(tool) ?? []
    paths.set(tool, path)
    while (index < end) {
      const x = index % w
      const y = h - Math.floor(index / w) - 0.5
      const length = Math.min(end - index, w - x)
      path.push(`M${x} ${y}h${length}`)
      index += length
    }
  }
  return Array.from(paths, ([tool, path]) => ({
    tool,
    colour: `hsl(${(tool * 137.5) % 360} 82% 44%)`,
    path: path.join(' '),
  }))
})
</script>

<template>
  <figure class="u1-preview">
    <figcaption :id="titleId">Vista superior do G-code</figcaption>
    <svg
      role="img"
      :aria-labelledby="titleId"
      :viewBox="`0 0 ${geometry.w} ${geometry.h}`"
      :width="geometry.w"
      :height="geometry.h"
      fill="none"
    >
      <template v-for="layer in geometryByTool" :key="layer.tool">
        <path v-if="layer.path" :d="layer.path" :stroke="layer.colour" />
      </template>
    </svg>
    <ul aria-label="Ferramentas no G-code">
      <li v-for="layer in geometryByTool" :key="layer.tool">
        <span
          aria-hidden="true"
          class="u1-preview-swatch"
          :style="{ backgroundColor: layer.colour }"
        ></span>
        T{{ layer.tool }}
      </li>
    </ul>
  </figure>
</template>

<style scoped>
.u1-preview {
  margin-inline: 0;
}
.u1-preview svg {
  display: block;
  max-width: 100%;
  height: auto;
}
.u1-preview ul {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  padding: 0;
  list-style: none;
}
.u1-preview-swatch {
  display: inline-block;
  width: 0.75em;
  height: 0.75em;
  border: 1px solid currentColor;
}
</style>
