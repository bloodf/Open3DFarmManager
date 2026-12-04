<script setup lang="ts">
// SPDX-License-Identifier: MIT
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { ref } from 'vue'

// Live region for the result of an action. It is always in the DOM so screen
// readers announce text added later, and it takes focus after an action.
defineProps<{
  message: string
  error?: boolean
  tone?: 'info' | 'warn' | 'error' | 'success' | 'neutral'
}>()
const element = ref<HTMLElement | null>(null)
defineExpose({ focus: () => element.value?.focus() })
</script>

<template>
  <p
    ref="element"
    class="settings-message"
    :class="{ filled: message !== '' }"
    :data-tone="error ? 'error' : (tone ?? 'info')"
    :role="error || tone === 'error' ? 'alert' : 'status'"
    tabindex="-1"
  >
    {{ message }}
  </p>
</template>

<style scoped>
.settings-message {
  margin: 0;
}
/* Empty, it stays in the accessibility tree but takes no space in the grid. */
.settings-message:not(.filled) {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.settings-message.filled {
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-inline-start-width: var(--space-1);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  overflow-wrap: anywhere;
}
/* The mark distinguishes severity without relying on colour alone. */
.settings-message.filled::before {
  content: 'ℹ ';
  font-weight: var(--font-weight-semibold);
  color: var(--state-printing-color);
}
.settings-message[data-tone='warn'].filled {
  border-color: var(--state-paused-color);
}
.settings-message[data-tone='warn'].filled::before {
  content: '! ';
  color: var(--state-paused-color);
}
.settings-message[data-tone='error'].filled {
  border-color: var(--state-error-color);
}
.settings-message[data-tone='error'].filled::before {
  content: '! ';
  color: var(--state-error-color);
}
.settings-message[data-tone='success'].filled {
  border-color: var(--state-idle-color);
}
.settings-message[data-tone='success'].filled::before {
  content: '✓ ';
  color: var(--state-idle-color);
}
.settings-message:focus-visible {
  outline: var(--focus-ring-width) solid var(--color-focus-ring);
  outline-offset: var(--focus-ring-offset);
}
</style>
