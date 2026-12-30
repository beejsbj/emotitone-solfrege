<template>
  <AnatomyDisplay
    title="Reel Switch &middot; Which reel? · Study for #279"
    :features="features"
    caption="On Loop 1 the strip says “Now”. On Loop 2 it says “New take”. The name beside the strip tells you which reel you’re on in both cases. Compare the same take below. This study is for review only."
  >
    <template #hero>
      <div class="reel-switch-specimen">
        <ReelIdentityStudy :reel="active">
          <ReelSwitch :reels="reels" :active-id="active.id" @change="turn">
            <PatternReel
              :key="active.id"
              :items="itemsFor(active.id)"
              :selected-id="selected[active.id]"
              :cyclic="false"
              @commit="(id) => (selected[active.id] = id)"
              @replace="report('Replace in Loop', $event)"
              @open-strudel="report('Open in Strudel', $event)"
              @delete="report('Delete', $event)"
            />
          </ReelSwitch>
        </ReelIdentityStudy>
        <div class="reel-switch-specimen__feedback">
          <span v-if="!lastAction">Swipe sideways or use ← →</span>
          <output>{{ lastAction }}</output>
        </div>
      </div>
    </template>

    <VariantGrid title="Still comparisons" class="reel-comparisons">
      <VariantCell v-for="example in examples" :key="example.caption" :caption="example.caption">
        <ReelIdentityStudy inert :reel="example.current || example.reels.length < 2 ? undefined : example.reel">
          <ReelSwitch :reels="example.reels" :active-id="example.reel.id">
            <PatternReel
              :items="itemsFor(example.reel.id)"
              :selected-id="example.selected"
              :cyclic="false"
            />
          </ReelSwitch>
        </ReelIdentityStudy>
      </VariantCell>
    </VariantGrid>
  </AnatomyDisplay>
</template>

<script setup lang="ts">
import { reactive, ref } from "vue";
import PatternReel, { type PatternReelItem } from "../../components/compounds/PatternReel.vue";
import ReelSwitch, { type ReelSwitchReel } from "../../components/compounds/ReelSwitch.vue";
import { instrumentIconFor } from "../../components/primatives/instrumentIcon";
import { staticNoteColorResolver } from "../../components/primatives/noteColorContext";
import { chromaticPitchHeight } from "../../services/scalePitch";
import type { ChromaticNote, MusicalMode } from "../../types/music";
import AnatomyDisplay from "../guide/AnatomyDisplay.vue";
import VariantCell from "../guide/VariantCell.vue";
import VariantGrid from "../guide/VariantGrid.vue";
import ReelIdentityStudy from "./ReelIdentityStudy.vue";

/** A strip as PhraseShelf maps one: root spine, notes on the Loop Dial. */
function strip(
  id: string,
  name: string,
  shelfTag: string,
  { key = "C" as ChromaticNote, pitchClass = 0, mode = "major" as MusicalMode, degrees = [0, 2, 4], instrument = "piano", label = "Piano" } = {},
  extra: Partial<PatternReelItem> = {},
): PatternReelItem {
  return {
    id,
    name,
    instrumentIcon: instrumentIconFor(instrument),
    instrumentLabel: label,
    rootLabel: `${key}4`,
    spine: staticNoteColorResolver.getKeyBackgroundByPitchClass(pitchClass, mode, key, 4, "colored", false).primaryColor,
    loopDial: degrees.map((scaleIndex) => ({
      color: staticNoteColorResolver.getKeyBackground(scaleIndex, mode, key, 4, "colored", false).primaryColor,
      durationMs: 320,
      height: chromaticPitchHeight({ scaleIndex, octave: 4 }, { key, mode }),
    })),
    shelfTag,
    canRename: false,
    actions: [{ kind: "open", label: `Open ${name} in Strudel` }],
    ...extra,
  };
}

const bass = { key: "A" as ChromaticNote, pitchClass: 9, mode: "minor" as MusicalMode, degrees: [0, 0, 4, 3], instrument: "gm_acoustic_bass", label: "Acoustic bass" };
const homeItems: PatternReelItem[] = [
  strip("golden-sun", "Golden Sun", "Library", { degrees: [4, 2, 0, 2, 4] }),
  strip("take-2", "Take 2", "3m ago", bass),
  strip("take-1", "Take 1", "4m ago"),
  strip("blank", "New take", "", {}, { loopDial: [], actions: [], stateLabel: "start a new take" }),
];
const loopOneItems: PatternReelItem[] = [
  strip("take-1", "Take 1", "Loop 1", {}, { tone: "take", lamp: "armed" }),
  strip("take-2", "Take 2", "Loop 1", bass),
  strip("take-3", "Take 3", "Now", { degrees: [0, 4, 2, 5] }, {
    tone: "take",
    lamp: "live",
    actions: [
      { kind: "replace", label: "Replace Take 1 in Loop 1 with Take 3" },
      { kind: "open", label: "Open Take 3 in Strudel" },
    ],
  }),
];
const loopTwoItems: PatternReelItem[] = [
  strip("golden-sun", "Golden Sun", "Loop 2", { degrees: [4, 2, 0, 2, 4] }),
  strip("take-2", "Take 2", "Loop 2", bass),
  strip("blank", "New take", "", {}, { loopDial: [], actions: [], stateLabel: "start a new take" }),
];

const reels: ReelSwitchReel[] = [
  { id: "home", name: "Every phrase", kind: "home" },
  { id: "loop-1", name: "Loop 1", kind: "loop", sounding: true },
  { id: "loop-2", name: "Loop 2", kind: "loop" },
];
const items: Record<string, PatternReelItem[]> = { home: homeItems, "loop-1": loopOneItems, "loop-2": loopTwoItems };
const itemsFor = (id: string) => items[id] ?? homeItems;

const [home, loopOne, loopTwo] = reels;
const examples = [
  { caption: "Current · Loop 1, new take over a pattern", reel: loopOne, reels, selected: "take-3", current: true },
  { caption: "Study · Loop 1, same take", reel: loopOne, reels, selected: "take-3" },
  { caption: "Home · Loop 1 playing", reel: home, reels, selected: "blank" },
  { caption: "Loop 2 · Loop 1 still playing", reel: loopTwo, reels, selected: "blank" },
  { caption: "Loop 1 · a saved pattern", reel: loopOne, reels, selected: "take-1" },
  { caption: "Only Home · no label or pips", reel: home, reels: [home], selected: "blank" },
];

const active = ref(home);
const selected = reactive<Record<string, string>>({ home: "blank", "loop-1": "take-3", "loop-2": "blank" });
const lastAction = ref("");

function turn(id: string) {
  const target = reels.find((reel) => reel.id === id);
  if (!target) return;
  active.value = target;
  lastAction.value = "";
}

function report(action: string, id: string) {
  const item = itemsFor(active.value.id).find((entry) => entry.id === id);
  lastAction.value = `${action} · ${item?.name ?? id}`;
}

const features = [
  { label: "Reel name", value: "An Ink label marks Home. An Ivory label shows the saved Loop’s name." },
  { label: "Playing", value: "The bright pip marks the reel in view. The Brass ring stays on Loop 1 in this silent example." },
  { label: "Turn", value: "Swipe left across the strip for the next reel. Swipe up or down to browse its patterns." },
  { label: "Keyboard", value: "Left and Right turn reels. Up and Down change patterns. The switch announces each turn." },
  { label: "Pips", value: "Home is a short bar. Each Loop gets a dot. With only Home the switch stays still and shows neither pips nor name." },
  { label: "Gesture", value: "Turn at a quarter of the width or with a quick throw of 24px at 0.5 px/ms. The screen edges stay free." },
  { label: "Reduced motion", value: "The reel turns on release without following the finger or sliding into place." },
  { label: "Source", value: "PhraseShelf supplies the reels in the app. ReelSwitch and PatternReel handle input. Only this guide adds the name beside the strip." },
];
</script>

<style scoped>
.reel-switch-specimen {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--s-4);
  inline-size: min(390px, 100%);
  padding-block-start: var(--s-11);
}

.reel-switch-specimen__feedback {
  color: var(--ivory-3);
  font: var(--t-caption);
  text-align: right;
  text-transform: uppercase;
}

.reel-comparisons :deep(.variant-grid__items) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.reel-comparisons :deep(.variant-cell__stage) {
  padding-block-start: var(--s-10);
}

@media (max-width: 760px) {
  .reel-comparisons :deep(.variant-grid__items) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
