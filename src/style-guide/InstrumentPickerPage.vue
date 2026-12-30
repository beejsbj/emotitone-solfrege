<template>
  <InstrumentSelector :source="source" />

  <main class="picker-page focused-page guide-paper--cobalt">
    <FocusedPoster layer="compositions" unit-id="instrument-picker" kicker="Focused page · live composition" title="Instrument Picker">
      <p>
        Open the Instrument handle at the top left. Choose a dimmed sound to watch it warm up.
        This local library simulates loading and keeps your settings unchanged.
      </p>
    </FocusedPoster>

    <div class="focused-page__body">
      <section class="focused-sheet" aria-labelledby="picker-direction-title">
        <header class="focused-sheet__head">
          <div>
            <p class="focused-sheet__source">Accepted · production source</p>
            <h2 id="picker-direction-title" class="focused-sheet__title">A loose library of labels</h2>
          </div>
          <Sticker variant="outline" color="ivory">Adopted</Sticker>
        </header>

        <div class="focused-well picker-page__stage">
          <p class="picker-page__stage-number" aria-hidden="true">01</p>
          <div>
            <p class="label">Live specimen</p>
            <p class="focused-sheet__prose">
              The fixed Instrument handle and its drawer come directly from
              <code>InstrumentSelector</code>. No gallery copy sits between this page and the
              production composition.
            </p>
          </div>
        </div>

        <dl class="focused-facts">
          <div><dt>Headings</dt><dd>The panel title sits on a leaning Ivory highlight band; its current bank and group labels use embossed Ink tape, with readable counts beside them.</dd></div>
          <div><dt>Ready</dt><dd>Ivory outline Stickers appear ahead of cold sounds.</dd></div>
          <div><dt>Cold</dt><dd>The same outline Sticker dimmed, without inventing another surface.</dd></div>
          <div><dt>Current</dt><dd>Filled Ivory Sticker; selection is the strongest stable event.</dd></div>
          <div><dt>Warming</dt><dd>Filled Ivory Sticker held with the current/ready sounds while the progress banner names the load.</dd></div>
          <div><dt>Icons</dt><dd>The shared instrument resolver identifies both Drawer handles and choice Stickers.</dd></div>
          <div><dt>Choice button</dt><dd>Invisible native semantics only; Sticker owns all visible choice geometry and material.</dd></div>
          <div><dt>Sound shaping</dt><dd>The leftmost Brass Shape tab holds six unframed Knobs for every instrument, with Reset in the panel header. Narrow screens use two rows of three.</dd></div>
        </dl>
      </section>

      <aside class="focused-slip">
        <p class="focused-slip__kicker">Definition closed</p>
        <h2>Sticker is the choice language</h2>
        <p>
          The picker owns grouping, ready-first ordering, and state mapping, not another choice
          component. Badge remains absent; brass is reserved for the Shape tab and its six Knobs and
          never enters the Sticker choice language.
        </p>
      </aside>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from "vue";
import Sticker from "@/components/primatives/Sticker";
import FocusedPoster from "./focused/FocusedPoster.vue";
import "./focused/focused-page.css";
import InstrumentSelector from "../components/InstrumentSelector.vue";
import { DEFAULT_INSTRUMENT } from "../data/instruments";
import { getLiveArticulation } from "@/services/liveArticulation";
import { NEUTRAL_SHAPE } from "@/services/shape";
import type { InstrumentSelectionResult, SynthControls } from "@/stores/instrument";

const currentInstrument = ref(DEFAULT_INSTRUMENT);
const warmingInstrument = ref<string | null>(null);
const ready = reactive(new Set([DEFAULT_INSTRUMENT, "sine", "square", "sawtooth", "piano", "vibraphone"]));
const shapes = reactive(new Map<string, SynthControls>());
const synthControls = computed(() => {
  const { attack, release } = getLiveArticulation(currentInstrument.value);
  return shapes.get(currentInstrument.value) ?? { ...NEUTRAL_SHAPE, attack, release };
});

// Only the local loading delay is simulated. The picker owns classification,
// ordering, the warmup banner and when a completed selection closes the drawer.
let cancelWarmup: (() => void) | undefined;
onBeforeUnmount(() => cancelWarmup?.());

async function setInstrument(instrument: string): Promise<InstrumentSelectionResult> {
  cancelWarmup?.();
  currentInstrument.value = instrument;
  if (ready.has(instrument)) return { status: "ready", instrument };

  warmingInstrument.value = instrument;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      ready.add(instrument);
      warmingInstrument.value = null;
      cancelWarmup = undefined;
      resolve({ status: "ready", instrument });
    }, 2000);
    cancelWarmup = () => {
      window.clearTimeout(timer);
      warmingInstrument.value = null;
      cancelWarmup = undefined;
      resolve({ status: "superseded", instrument });
    };
  });
}

const source = reactive({
  sounds: [
    ...ready, "gm_pad_warm", "gm_lead_1_square", "gm_harpsichord", "marimba", "harp",
    "organ_full", "gm_flute", "gm_acoustic_guitar_nylon",
  ],
  currentInstrument,
  warmingInstrument,
  warmupMessage: "Preparing instrument...",
  lastWarmupError: null,
  lastWarmupErrorInstrument: null,
  isInteractionLocked: computed(() => warmingInstrument.value !== null),
  isInstrumentReady: (name: string) => ready.has(name),
  isInstrumentWarming: (name: string) => warmingInstrument.value === name,
  setInstrument,
  synthControls,
  setSynthControl(key: keyof SynthControls, value: number) {
    shapes.set(currentInstrument.value, { ...synthControls.value, [key]: value });
  },
  resetSynthControls() {
    shapes.delete(currentInstrument.value);
  },
});
</script>

<style scoped>
.picker-page { min-height: 100vh; }

.picker-page__stage {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: clamp(18px, 4vw, 42px);
  min-height: 210px; /* was 15rem at the guide's former 14px root */
  padding: clamp(24px, 5vw, 48px);
}

.picker-page__stage-number {
  margin: 0;
  padding: .14em .18em .1em;
  background: var(--guide-paper);
  color: var(--guide-paper-ink);
  clip-path: var(--clip-tile);
  font: 700 clamp(56px, 10vw, 96px)/1 var(--font-display);
  letter-spacing: var(--tracking-display);
  transform: rotate(var(--rot-tile-2));
}

.picker-page__stage .label { margin-bottom: var(--s-4); }

@media (max-width: 460px) {
  .picker-page__stage { grid-template-columns: 1fr; min-height: 182px; }
  .picker-page__stage-number { justify-self: start; }
}
</style>
