import { describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import { usePhrasesStore } from "@/stores/phrases";
import { serializePatternsState } from "@/services/patternPersistence";

function report(metrics: Record<string, number>) {
  console.info(JSON.stringify(metrics));
}

describe("pattern persistence benchmark", () => {
  it("compares native and optimized JSON on a 512-note reactive Pinia state", () => {
    setActivePinia(createPinia());
    const store = usePhrasesStore();
    store.take.notes.push(...Array.from({ length: 512 }, (_, index) => ({
      id: `note-${index}`, note: "C4", scaleDegree: 1, scaleIndex: 0,
      octave: 4, frequency: 261.63, velocity: 0.8,
      pressTime: index * 500, releaseTime: index * 500 + 300, duration: 300,
    })));
    for (let i = 0; i < 10; i++) {
      JSON.stringify(store.$state);
      serializePatternsState(store.$state);
    }
    const iterations = 50;
    const legacyStart = performance.now();
    for (let i = 0; i < iterations; i++) JSON.stringify(store.$state);
    const legacyMs = performance.now() - legacyStart;
    const optimizedStart = performance.now();
    for (let i = 0; i < iterations; i++) serializePatternsState(store.$state);
    const optimizedMs = performance.now() - optimizedStart;
    const stateSize = JSON.stringify(store.$state).length;
    report({
      iterations,
      legacyMs: Number(legacyMs.toFixed(2)),
      optimizedMs: Number(optimizedMs.toFixed(2)),
      improvementPercent: Number(((1 - optimizedMs / legacyMs) * 100).toFixed(1)),
      stateSizeBytes: stateSize,
      noteCount: store.takeNotes.length,
    });
    store.removeEventListeners();
    store.$dispose();
  });

  it.each([128, 512, 2048])("records and saves successive releases after %i notes", async (history) => {
    setActivePinia(createPinia());
    const store = usePhrasesStore();
    const start = Date.now();
    function press(index: number) {
      store.handleNotePressed({ detail: {
        noteId: String(index), noteName: "C4", solfegeIndex: 0, octave: 4,
        frequency: 261.63, velocity: 0.8, timestamp: start + index * 125,
        articulation: { attack: 0.01, decay: 0.1, sustain: 1, release: 0.2 },
      } } as CustomEvent);
    }
    function release(index: number) {
      store.handleNoteReleased({ detail: {
        noteId: String(index), timestamp: start + index * 125 + 90,
      } } as CustomEvent);
    }
    try {
      for (let i = 0; i < history; i++) {
        press(i);
        release(i);
      }
      await nextTick();
      const releaseMs: number[] = [];
      const savedMs: number[] = [];
      const iterations = 31;
      for (let i = history; i < history + iterations; i++) {
        press(i);
        const before = performance.now();
        release(i);
        releaseMs.push(performance.now() - before);
        await nextTick();
        savedMs.push(performance.now() - before);
      }
      const median = (times: number[]) => times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
      report({ history, iterations, releaseMs: median(releaseMs), releaseThroughSaveMs: median(savedMs) });
      const saved = JSON.parse(localStorage.getItem("phrases")!).data.book;
      expect(saved.phrases[0].notes).toHaveLength(history + iterations);
    } finally {
      store.$dispose();
    }
  }, 30_000);
});
