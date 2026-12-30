<script setup lang="ts">
import type { ReelSwitchReel } from "@/components/compounds/ReelSwitch.vue";

// A visual proposal for #279. The slotted ReelSwitch owns the announcement,
// focus and all turning. A lone home reel needs no label.
defineProps<{ reel?: ReelSwitchReel }>();
</script>

<template>
  <div class="reel-study">
    <span
      v-if="reel"
      class="reel-study__label"
      :class="{ 'reel-study__label--loop': reel.kind === 'loop' }"
      aria-hidden="true"
    >
      <span>Reel</span>
      <strong>{{ reel.kind === "home" ? "Home" : reel.name }}</strong>
    </span>
    <slot />
  </div>
</template>

<style scoped>
.reel-study {
  display: flex;
  inline-size: 100%;
  min-inline-size: 0;
}

/* Keep the name clear of the unwound stack and the turn keys on focus.
   The strip still sets the height, even when its shelf word is "Now". */
.reel-study__label {
  z-index: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  flex: none;
  align-content: center;
  justify-items: center;
  gap: var(--s-1);
  min-inline-size: var(--s-11);
  max-inline-size: 28%;
  padding-inline: var(--s-3);
  box-sizing: border-box;
  clip-path: var(--clip-tab);
  background: var(--ink-3);
  color: var(--ivory);
  font: var(--t-caption);
  letter-spacing: var(--tracking-label);
  text-transform: uppercase;
  pointer-events: none;
  user-select: none;
}

.reel-study__label--loop {
  background: var(--ivory);
  color: var(--ink);
}

.reel-study__label strong {
  max-inline-size: 100%;
  overflow: hidden;
  font: var(--t-h2);
  letter-spacing: var(--tracking-display);
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (forced-colors: active) {
  .reel-study__label {
    clip-path: none;
    background: Canvas;
    color: CanvasText;
  }

  .reel-study__label--loop {
    forced-color-adjust: none;
    background: CanvasText;
    color: Canvas;
  }
}
</style>
