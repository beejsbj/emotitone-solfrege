<script setup lang="ts">
import { ref } from "vue";
import PatternStrip, { type PatternStripItem } from "../../components/compounds/PatternStrip.vue";
import { instrumentIconFor } from "../../components/primatives/instrumentIcon";
import { useMusicColor } from "../../composables/useMusicColor";
import { pitchSolfege } from "../../domain/musicalIdentity";
import { chromaticPitchHeight } from "../../services/scalePitch";

const { getStaticPrimaryColorByPitchClass } = useMusicColor();
// Use the same three synthetic pitches for the dial and the contour.
const pitches = [0, 2, 4];
const contour = pitches.map((pitch) => pitchSolfege(pitch, { tonic: "C", mode: "major" })).join(" ");
const member: PatternStripItem = {
  id: "loop-member",
  name: "Take 7",
  shelfTag: "Loop 2",
  stateLabel: `in Loop 2, ${contour}`,
  instrumentIcon: instrumentIconFor("gm_acoustic_guitar_nylon"),
  instrumentLabel: "acoustic guitar nylon",
  rootLabel: "C4",
  spine: getStaticPrimaryColorByPitchClass(0, "major", "C", 4),
  loopDial: pitches.map((pitch) => ({
    color: getStaticPrimaryColorByPitchClass(pitch, "major", "C", 4),
    durationMs: 250,
    height: chromaticPitchHeight({ pitchClassIndex: pitch, octave: 4 }, { key: "C", mode: "major" }),
  })),
  canRename: false,
  actions: [{ kind: "open", label: "Open Take 7 in Strudel" }],
};
const comparison = [
  { label: "With solfège", item: { ...member, id: "loop-member-contour", detail: contour } },
  { label: "Instrument first · proposal", item: member },
];
const comparisonAction = ref("Select a strip or try its Open key");
</script>

<template>
  <section class="strip-contour" aria-label="Solfège on a Loop reel">
    <h3>Space for the instrument</h3>
    <p>Compare the same Loop member at phone width. Both versions keep the syllables in the spoken label.</p>
    <figure v-for="{ label, item } in comparison" :key="item.id">
      <figcaption>{{ label }}</figcaption>
      <PatternStrip
        :item="item"
        @select="comparisonAction = label + ' · Select ' + item.name"
        @open-strudel="comparisonAction = label + ' · Open ' + item.name"
      />
    </figure>
    <output aria-live="polite">{{ comparisonAction }}</output>
  </section>
</template>

<style scoped>
.strip-contour {
  display: grid;
  gap: var(--s-4);
  margin-block: var(--s-8);
  color: var(--ivory);
}

.strip-contour h3 {
  margin: 0;
  font: 700 22px/1 var(--font-display);
}

.strip-contour figure {
  display: grid;
  gap: var(--s-2);
  width: min(100%, 358px);
  min-width: 0;
  margin: 0;
}

.strip-contour p,
.strip-contour figcaption,
.strip-contour output {
  margin: 0;
  font: var(--t-caption);
  color: var(--ivory-2);
}
</style>
