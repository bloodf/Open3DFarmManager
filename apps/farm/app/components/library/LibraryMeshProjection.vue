<script setup lang="ts">
type Point2 = readonly [number, number]
type ProjectedTriangle = {
  /** Stable across renders and qualified by the parent selection context. */
  key: string
  index: number
  points: readonly [Point2, Point2, Point2]
  label: string
}

const props = defineProps<{
  triangles: readonly ProjectedTriangle[]
  viewBox: readonly [number, number, number, number]
  selectedKey: string | null
  canSelect: boolean
  disabledReason: string | null
}>()

const emit = defineEmits<{
  select: [selection: { key: string; index: number }]
}>()

function select(triangle: ProjectedTriangle) {
  if (props.canSelect)
    emit('select', { key: triangle.key, index: triangle.index })
}
</script>

<template>
  <div class="mesh-projection">
    <p v-if="!triangles.length" class="mesh-projection__note">
      Não há triângulos para mostrar nesta vista.
    </p>
    <template v-else>
      <p v-if="!canSelect && disabledReason" class="mesh-projection__note">
        {{ disabledReason }}
      </p>
      <svg
        class="mesh-projection__svg"
        :viewBox="viewBox.join(' ')"
        role="group"
        aria-label="Projeção da malha"
      >
        <polygon
          v-for="triangle in triangles"
          :key="triangle.key"
          :points="triangle.points.map((point) => point.join(',')).join(' ')"
          :class="{
            'mesh-projection__triangle--selected': triangle.key === selectedKey,
          }"
          class="mesh-projection__triangle"
          role="button"
          :aria-label="triangle.label"
          :aria-pressed="triangle.key === selectedKey"
          :aria-disabled="!canSelect"
          :tabindex="canSelect ? 0 : -1"
          @click="select(triangle)"
          @keydown.enter.prevent="select(triangle)"
          @keydown.space.prevent="select(triangle)"
        />
      </svg>
    </template>
  </div>
</template>

<style scoped>
.mesh-projection {
  min-width: 0;
}

.mesh-projection__note {
  overflow-wrap: anywhere;
  color: var(--color-text-muted);
}

.mesh-projection__svg {
  display: block;
  width: 100%;
  max-height: 32rem;
  background: var(--color-surface-raised);
  border: 1px solid var(--color-border);
}

.mesh-projection__triangle {
  fill: var(--color-surface);
  stroke: var(--color-text-muted);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  cursor: pointer;
}

.mesh-projection__triangle[aria-disabled='true'] {
  cursor: default;
}

.mesh-projection__triangle--selected {
  fill: var(--color-accent);
  stroke: var(--color-text);
}

.mesh-projection__triangle:focus-visible {
  stroke: var(--color-accent);
  stroke-width: 3;
  outline: none;
}
</style>
