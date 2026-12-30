<script setup lang="ts">
import { onMounted, ref, type ObjectDirective } from "vue";
import { createHarmonicTypography } from "@/composables/canvas/harmonicTypography";
import { sizeStageCanvas } from "@/composables/canvas/stageCanvas";
import { intervalBetween, nameChord, type ChordIdentity } from "@/domain/musicalIdentity";
import type { HarmonicGeometryScene } from "@/types/canvas";

const key = { tonic: "C", mode: "major" } as const;
const am = nameChord("A", "minor", key);
const c = nameChord("C", "major", key);
const am7 = nameChord("A", "minor7", key);
const aMaj7 = nameChord("A", "major7", key);
const ac = intervalBetween("A3", "C4")!;
const ce = intervalBetween("C4", "E4")!;
const eg = intervalBetween("E4", "G4")!;

// Only the ink on the page varies. Keep the chord symbol the painter uses
// for musical identity separate from the proposed and historical strings.
function sample(chord: ChordIdentity, headline: string, stamps: string[] = []) {
  return { chord, headline, stamps };
}

const groups = [
  {
    title: "Current Stage",
    examples: [
      sample(am, am.symbol, [ac.label, ce.label]),
      sample(c, c.symbol, [ce.label, eg.label]),
      sample(am7, am7.symbol),
      sample(aMaj7, aMaj7.symbol),
    ],
  },
  {
    title: "Option · min and maj",
    examples: [
      sample(am, "Amin", ["min3", "maj3"]),
      sample(c, "Cmaj", ["maj3", "min3"]),
      sample(am7, "Amin7"),
      sample(aMaj7, "Amaj7"),
    ],
  },
  {
    title: "Original report",
    examples: [
      sample(am7, "Am7", [ac.tonal]),
      sample(aMaj7, "AM7", [ce.tonal]),
    ],
  },
];

const font = ref<"loading" | "ready" | "unavailable">("loading");
onMounted(async () => {
  try {
    const faces = await document.fonts.load('16px "Lets Jazz"');
    font.value = faces.length ? "ready" : "unavailable";
  } catch {
    font.value = "unavailable";
  }
});

const paint = createHarmonicTypography();
const width = 166;
const height = (stamps: string[]) => stamps.length ? 116 : 76;

// Fixed CSS pixels, just like Stage. Only the backing store scales for DPR.
const vLettering: ObjectDirective<HTMLCanvasElement, ReturnType<typeof sample>> = {
  mounted(canvas, { value: { chord, headline, stamps } }) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const viewport = { width, height: height(stamps) };
    sizeStageCanvas(canvas, ctx, width, viewport.height);
    const centroid = { x: width / 2, y: viewport.height - 38 };
    const scene: HarmonicGeometryScene = {
      viewport, centroid, radius: 0, points: [], orderedPoints: [], boundaryEdges: [], interiorEdges: [],
      connectionMode: "merge",
      chordSymbol: chord.symbol,
      primaryLabel: { ...centroid, lines: [headline], roles: ["chord"], size: "lg" },
      auxiliaryLabels: [],
      renderedConnections: [],
    };
    // Isolate just the third(s) on short, tilted Merge joins. The Stage
    // painter owns stamp placement, type size, glyph tilt and Ink offsets.
    stamps.forEach((stamp, i) => {
      const notePair: [string, string] = [chord.members[i], chord.members[i + 1]];
      const x = (i + 0.5) * width / stamps.length;
      const y = 24;
      const rise = i === 0 ? 5 : -5;
      scene.auxiliaryLabels.push({ x, y, notePair, size: "sm", roles: ["interval"], lines: [stamp] });
      scene.renderedConnections!.push({
        notePair, material: "merge", colors: ["transparent", "transparent"], opacity: 1,
        points: [{ x: x - 24, y: y + rise }, { x: x + 24, y: y - rise }],
      });
    });
    paint(ctx, scene, 1, true);
  },
};
</script>

<template>
  <main class="lettering guide-paper--cobalt">
    <header>
      <a href="/style-guide/stage">← Live Stage</a>
      <h1>Minor and major</h1>
      <p>Lets Jazz · 16px Merge stamps · 38px chords</p>
      <p>Read the thirds left to right, from the root up. Which pair can you tell apart at a glance?</p>
    </header>
    <p v-if="font !== 'ready'" role="status">
      {{ font === "loading" ? "Loading Lets Jazz…" : "Lets Jazz could not load. Reload to compare the labels." }}
    </p>
    <div v-else class="lettering__groups">
      <section v-for="group in groups" :key="group.title">
        <h2 class="label">{{ group.title }}</h2>
        <figure v-for="example in group.examples" :key="example.chord.symbol">
          <figcaption>{{ example.chord.spoken }}</figcaption>
          <canvas
            v-lettering="example"
            role="img"
            :aria-label="[...example.stamps, example.headline].join(', ')"
            :style="{ width: width + 'px', height: height(example.stamps) + 'px' }"
          />
        </figure>
      </section>
    </div>
  </main>
</template>

<style scoped>
.lettering {
  max-width: 1160px;
  margin: auto;
  padding: var(--s-6) var(--s-5);
  font: var(--t-body-s-mono);
  color: var(--ivory-2);
}

.lettering header {
  max-width: 60ch;
  margin-bottom: var(--s-7);
}

.lettering a { color: var(--guide-paper-text); }
.lettering h1 { color: var(--ivory); margin-bottom: var(--s-4); }
.lettering header p + p { margin-top: var(--s-3); }

.lettering__groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 332px), 1fr));
  gap: var(--s-6);
}

.lettering section {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  align-content: start;
}

.lettering h2 {
  grid-column: 1 / -1;
  margin-bottom: var(--s-5);
  padding: var(--s-4) var(--s-5);
  background: var(--ink-3);
}

.lettering figure {
  display: grid;
  justify-items: center;
}

@media (max-width: 355px) {
  .lettering section { grid-template-columns: 1fr; }
}

@media (forced-colors: active) {
  .lettering canvas {
    forced-color-adjust: none;
    background: var(--ink);
  }
}
</style>
