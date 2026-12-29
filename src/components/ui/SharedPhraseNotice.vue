<template>
  <div
    v-if="sharedPhraseNotice && !saveFailureNotice"
    class="shared-phrase-notice"
    :class="{ 'shared-phrase-notice--link': sharedPhraseLink }"
    data-testid="shared-phrase-notice"
    :style="clearance ? { '--shared-notice-clearance': `${clearance}px` } : undefined"
    @keydown.esc.stop="dismissSharedPhraseNotice"
  >
    <div v-if="sharedPhraseLink" class="phrase-link">
      <span role="status">{{ sharedPhraseNotice }}</span>
      <div class="flex items-center gap-3">
        <input
          ref="linkField"
          class="min-w-0 flex-1 select-text rounded px-2 py-1"
          aria-label="Phrase link"
          readonly
          :value="sharedPhraseLink.url"
          @focus="linkField?.select()"
          @click="linkField?.select()"
        />
        <Button
          class="phrase-link__copy"
          tone="ivory"
          accessible-name="Copy link"
          :loading="sharedPhraseLink.state === 'copying'"
          @click="retryCopy"
        >Copy link</Button>
        <Button accessible-name="Dismiss link" @click="dismissSharedPhraseNotice">
          <X aria-hidden="true" />
        </Button>
      </div>
    </div>
    <Sticker
      v-else
      variant="fill"
      color="ivory"
      paper="cut"
      role="status"
      @pointerdown="dismissSharedPhraseNotice"
    >{{ sharedPhraseNotice }}</Sticker>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { X } from "lucide-vue-next";
import Button from "@/components/primatives/Button.vue";
import { saveFailureNotice } from "@/services/safeStorage";
import Sticker from "@/components/primatives/Sticker";
import { topNoticeClearance } from "@/composables/useTopNoticeClearance";
import {
  copyPhraseLink,
  dismissSharedPhraseNotice,
  sharedPhraseLink,
  sharedPhraseNotice,
} from "@/composables/useSharedPhraseLink";

const linkField = ref<HTMLInputElement>();
const clearance = computed(() => topNoticeClearance.value);

function retryCopy() {
  if (sharedPhraseLink.value) void copyPhraseLink(sharedPhraseLink.value.url);
}
</script>

<style scoped>
.shared-phrase-notice {
  position: fixed;
  /* Save warnings have priority in this slot; shared results wait for them. */
  top: max(
    calc(env(safe-area-inset-top, 0px) + var(--s-5) + var(--hit-min)),
    var(--shared-notice-clearance, 0px)
  );
  left: 56px;
  right: 56px;
  z-index: 90;
  display: flex;
  justify-content: center;
  padding: 6px;
}

.shared-phrase-notice--link {
  inset-inline: var(--s-4);
  pointer-events: none;
}

.phrase-link {
  width: min(100%, 30rem);
  padding: var(--s-5);
  border: 1px solid var(--ink-5);
  border-radius: var(--s-5);
  background: var(--ink-3);
  color: var(--ivory);
  pointer-events: auto;
}

.phrase-link input {
  font-family: var(--font-mono);
  font-size: var(--input-text-min);
  background: var(--ink);
  color: var(--ivory);
}

.phrase-link .phrase-link__copy {
  inline-size: 6rem;
  --button-radius: var(--s-5);
}
</style>
