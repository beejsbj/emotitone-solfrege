import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  closeTake, createPhraseBook, getTake, keepTake, phraseTitle, pressNote, releaseNote,
} from "@/domain/phraseBook";
import { createPhrasePersistence, type PersistedPhraseState } from "@/services/phrasePersistence";
import { NEUTRAL_SHAPE } from "@/services/shape";
import type { HeldNote, PhraseBook, PhraseContext } from "@/types/phrases";

const now = Date.UTC(2026, 9, 19);
const context: PhraseContext = { key: "C", mode: "major", instrument: "piano", octave: 4, bpm: 120, shape: { ...NEUTRAL_SHAPE } };
const cleanups: (() => void)[] = [];

function openTab() {
  const events = new EventTarget();
  let state: PersistedPhraseState;
  const binding = createPhrasePersistence(
    () => ({ book: createPhraseBook(context, now), isRecordingEnabled: true }),
    () => context,
    { adopt: (next) => { state = next; } },
  );
  state = binding.load();
  const stop = binding.listen(() => state, events);
  cleanups.push(() => { stop(); binding.unregister(); });
  return {
    get book() { return state.book; },
    save() { expect(binding.save(state)).toBe(true); },
    hear(value: string) { events.dispatchEvent(new StorageEvent("storage", { key: "phrases", newValue: value })); },
  };
}

function play(book: PhraseBook, id: string) {
  const held = new Map<string, HeldNote>();
  pressNote(book, held, { noteId: id, wallTime: now, context, note: "C4", scaleDegree: 1, scaleIndex: 0, octave: 4 });
  expect(releaseNote(book, held, id, now + 120, {}, () => id)).not.toBeNull();
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  localStorage.clear();
});
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
});

// #312. Both desks can hand out 7 locally. Preserve the evidence needed to
// decide how to distinguish their titles without choosing a new numbering rule.
it.each([
  ["a", "a"], ["a", "b"], ["b", "a"], ["b", "b"],
] as const)("keeps both takes when %s saves first and %s hears first", (writer, listener) => {
  const a = openTab();
  a.book.takeCounter = 5;
  play(a.book, "earlier");
  const earlier = getTake(a.book);
  earlier.name = "Opening";
  expect(keepTake(a.book, now, context)).toBe(earlier.id);
  a.save();
  const b = openTab();
  for (const [tab, id] of [[a, "left"], [b, "right"]] as const) {
    expect(tab.book.takeCounter).toBe(6);
    const take = closeTake(tab.book, now, context, () => id);
    play(tab.book, id + "-note");
    expect(phraseTitle(take)).toBe("Take 7");
    closeTake(tab.book, now + 120, context, () => id + "-desk", undefined, "navigate");
  }

  // Queue events until both have written. One event now carries a stale
  // snapshot, so the binding has to read the shared shelf again.
  const [first, second] = writer === "a" ? [a, b] : [b, a];
  first.save();
  const initial = localStorage.getItem("phrases")!;
  second.save();
  const merged = localStorage.getItem("phrases")!;
  expect(merged).not.toBe(initial);
  const writes = vi.spyOn(localStorage, "setItem");
  const order = listener === "a" ? [a, b] : [b, a];
  for (const tab of order) tab.hear(tab === first ? merged : initial);

  function shelf(book: PhraseBook) {
    return book.phrases.filter((phrase) => phrase.shelf !== "take")
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((phrase) => [phrase.id, phrase.number, phraseTitle(phrase), phrase.notes.map((note) => note.id)]);
  }
  const saved = (JSON.parse(merged).data as PersistedPhraseState).book;
  expect(shelf(saved)).toHaveLength(3);
  expect(shelf(saved)).toEqual(expect.arrayContaining([
    [earlier.id, 6, "Opening", ["earlier"]],
    ["left", 7, "Take 7", ["left-note"]],
    ["right", 7, "Take 7", ["right-note"]],
  ]));
  for (const book of [a.book, b.book, openTab().book]) {
    expect(book.takeCounter).toBe(7);
    expect(shelf(book)).toEqual(shelf(saved));
  }
  expect([a.book.takeId, b.book.takeId]).toEqual(["left-desk", "right-desk"]);
  for (let round = 0; round < 3; round++) {
    for (const tab of order) {
      tab.save();
      tab.hear(merged);
    }
  }
  expect(writes.mock.calls.filter(([key]) => key === "phrases")).toHaveLength(0);
  expect(localStorage.getItem("phrases")).toBe(merged);
});
