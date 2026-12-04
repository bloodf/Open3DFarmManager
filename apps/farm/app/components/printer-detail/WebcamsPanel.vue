<script setup lang="ts">
// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { computed, ref, useId } from 'vue'
import type { z } from 'zod'
import type { PrinterDetailStreamUpdate } from '../../../../../packages/farm-protocol/src/printer-detail.ts'
import Button from '../ui/Button.vue'
import {
  cameraUnavailableReason,
  selectedCameraIndex,
} from '../../utils/orca-webcam-selection'
import CameraDisplay from '../CameraDisplay.vue'

type Webcam = NonNullable<
  z.infer<typeof PrinterDetailStreamUpdate>['detail']['webcams']
>[number]
const props = defineProps<{
  webcams: readonly Webcam[]
  streamFor: (uid: string) => MediaStream | null
}>()
const headingId = useId()
const selected = ref(0)
const activeIndex = computed(() =>
  selectedCameraIndex(selected.value, props.webcams.length),
)
const webcam = computed(() => props.webcams[activeIndex.value])
const stream = computed(() => {
  const camera = webcam.value
  return camera?.enabled && camera.uid ? props.streamFor(camera.uid) : null
})
const transform = computed(() => {
  const camera = webcam.value
  return camera
    ? `rotate(${camera.rotation}deg) scale(${camera.flipHorizontal ? -1 : 1}, ${camera.flipVertical ? -1 : 1})`
    : undefined
})
const display = ref<HTMLElement | null>(null)
const fullscreenError = ref(false)
async function fullscreen() {
  fullscreenError.value = false
  try {
    await display.value?.requestFullscreen()
  } catch {
    fullscreenError.value = true
  }
}
</script>

<template>
  <section class="webcams" :aria-labelledby="headingId">
    <h2 :id="headingId">Câmeras</h2>
    <p v-if="!webcams.length" class="webcams-empty" role="status">
      Nenhuma câmera cadastrada.
    </p>
    <template v-else>
      <ul class="webcams-list" aria-label="Câmeras">
        <li
          v-for="(item, index) in webcams"
          :key="index"
          :data-selected="activeIndex === index || undefined"
        >
          <button
            type="button"
            class="webcams-pick"
            :aria-pressed="activeIndex === index"
            @click="selected = index"
          >
            {{ item.name }}{{ item.enabled ? '' : ' (desativada)' }}
          </button>
        </li>
      </ul>
      <div ref="display" class="webcam-display">
        <div v-if="stream" class="webcam-tools">
          <Button type="button" @click="fullscreen">Tela cheia</Button>
        </div>
        <p v-if="fullscreenError" class="webcams-error" role="status">
          Não foi possível abrir a tela cheia.
        </p>
        <CameraDisplay
          v-if="stream"
          :key="activeIndex"
          :stream="stream"
          :style="{ '--webcam-transform': transform }"
        />
        <div v-else class="webcams-empty">
          <p role="status">{{ cameraUnavailableReason(webcam) }}</p>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.webcams {
  display: grid;
  gap: var(--space-4);
  min-width: 0;
  margin-block: var(--space-5);
}
.webcams h2 {
  margin: 0;
  font-size: var(--font-size-lg);
}
.webcams p {
  margin: 0;
  max-width: none;
}
.webcams-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.webcams-list li {
  border-bottom: 1px solid var(--color-border);
}
.webcams-list li[data-selected] {
  box-shadow: inset 3px 0 0 var(--color-text);
}
.webcams-pick {
  display: block;
  width: 100%;
  min-height: 52px;
  padding: var(--space-2) var(--space-4);
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.webcams-pick:focus-visible {
  outline: var(--focus-ring);
  outline-offset: -2px;
}
.webcam-display {
  display: grid;
  gap: var(--space-3);
  min-width: 0;
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
}
.webcam-display :deep(.camera) {
  margin-block: 0;
}
.webcam-tools {
  display: flex;
  justify-content: flex-end;
}
.webcams-empty {
  display: grid;
  gap: var(--space-1);
  padding: var(--space-5) var(--space-4);
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  text-align: center;
  justify-items: center;
}
.webcams-error {
  color: var(--printer-error);
}
.webcam-display :deep(video) {
  transform: var(--webcam-transform, none);
}
.webcam-display:fullscreen {
  background: Canvas;
  color: CanvasText;
  align-content: center;
  overflow: auto;
}
.webcam-display:fullscreen :deep(video) {
  max-height: 85vh;
}
</style>
