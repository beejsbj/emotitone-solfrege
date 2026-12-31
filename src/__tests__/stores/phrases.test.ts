import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { createApp, nextTick } from "vue";
import piniaPluginPersistedstate from "pinia-plugin-persistedstate";
import { setActivePinia } from "pinia";
import { createTestPinia } from "../helpers/test-utils";
import { usePhrasesStore, libraryPhrases } from "@/stores/phrases";
import { useKeyboardDrawerStore } from "@/stores/keyboardDrawer";
import { useMusicStore } from "@/stores/music";
import { useInstrumentStore } from "@/stores/instrument";
import { useVisualConfigStore } from "@/stores/visualConfig";
import { isPrewarmed, prewarmSoundSamples } from "@/services/audioEngine";
import { bindingFor } from "@/services/persistenceCodec";
import { listPhraseBackups } from "@/services/phraseBackups";
import {
  deserializePatternsState,
  serializePatternsState,
} from "@/services/patternPersistence";


const START = new Date("2026-09-26T12:00:00Z").getTime();

type Store = ReturnType<typeof usePhrasesStore>;

function tap(store: Store, noteId: string, solfegeIndex: number, at: number, extra = {}) {
  store.handleNotePressed({
    detail: { noteId, noteName: "C4", solfegeIndex, octave: 4, timestamp: at, ...extra },
  } as CustomEvent);
  store.handleNoteReleased({ detail: { noteId, timestamp: at + 200 } } as CustomEvent);
}

function playPhrase(store: Store, prefix: string, at: number) {
  [0, 2, 4].forEach((degree, index) => tap(store, `${prefix}-${index}`, degree, at + index * 300));
}

describe("phrases store", () => {
  let store: Store;

  beforeEach(() => {
    vi.mocked(isPrewarmed).mockReturnValue(true);
    vi.mocked(prewarmSoundSamples).mockResolvedValue(undefined);
    localStorage.clear();
    vi.spyOn(Date, "now").mockReturnValue(START);
    setActivePinia(createTestPinia());
    useVisualConfigStore().updateConfig("codeStrip", { bpm: 120 });
    store = usePhrasesStore();
  });

  afterEach(() => {
    store?.removeEventListeners();
    store?.$dispose();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("records played notes into the take, in phrase time", () => {
    playPhrase(store, "a", START);
    expect(store.takeNotes.map((note) => note.pressTime)).toEqual([0, 300, 600]);
    expect(store.lastLiveNoteId).toBe(store.takeNotes[2].id);
    expect(store.takeContext.key).toBe(useMusicStore().currentKey);
  });

  it("ignores playback and explicitly unrecorded notes", () => {
    tap(store, "p", 0, START, { source: "strudel-playback" });
    tap(store, "q", 0, START + 300, { record: false });
    // The worklet pattern transport's own attacks never enter the open take.
    tap(store, "t", 0, START + 600, { source: "pattern-playback" });
    expect(store.takeNotes).toEqual([]);
  });

  it("reports a held key in the take as sounding", () => {
    store.handleNotePressed({
      detail: { noteId: "held", noteName: "C4", solfegeIndex: 0, octave: 4, timestamp: START },
    } as CustomEvent);
    expect(store.isTakeSounding).toBe(true);
    store.handleNoteReleased({ detail: { noteId: "held", timestamp: START + 200 } } as CustomEvent);
    expect(store.isTakeSounding).toBe(false);
  });

  it("keeps the take on Return and leaves an empty take", () => {
    playPhrase(store, "a", START);
    const keptId = store.keepTake();
    expect(store.shelves.kept.map((phrase) => phrase.id)).toEqual([keptId]);
    expect(store.takeNotes).toEqual([]);
  });

  it("points the live controls at a phrase it puts on the desk", async () => {
    const golden = libraryPhrases.find((phrase) => phrase.context.key !== "C")!;
    store.openPhrase(golden.id);
    await nextTick();
    expect(useMusicStore().currentKey).toBe(golden.context.key);
    expect(useKeyboardDrawerStore().keyboardConfig.mainOctave).toBe(golden.context.octave);
    expect(store.take.derivedFrom?.id).toBe(golden.id);
    // The controls moving to the phrase's own context must not re-skin it.
    expect(store.takeNotes.map((note) => note.note)).toEqual(golden.notes.map((note) => note.note));
  });

  describe("opening a phrase moves the controls and nothing else", () => {
    // The controls watcher runs after a sync has finished, so it sees the new
    // controls as an ordinary change. It must find the phrase already matching them.
    function keptWith(id: string, patch: { key: "D" | "G"; mode: "minor" | "dorian"; instrument: string; octave: number }) {
      const source = JSON.parse(JSON.stringify(libraryPhrases.find((phrase) => phrase.id === "pattern-twinkle-1")!));
      source.id = id;
      source.shelf = "kept";
      Object.assign(source.context, patch, {
        shape: { cutoff: 4000, resonance: 3, room: 0.4, delay: 0.2, attack: 0.05, release: 0.8 },
      });
      store.book.phrases.push(source);
      return source;
    }

    async function settle() {
      for (let i = 0; i < 4; i += 1) await nextTick();
    }

    it.each([
      ["a Kept phrase in another key, mode, octave, sound and Shape", () => keptWith("k1", { key: "D", mode: "minor", instrument: "sawtooth", octave: 3 })],
      ["a Kept phrase on a sound that is already selected", () => keptWith("k2", { key: "G", mode: "dorian", instrument: useInstrumentStore().currentInstrument, octave: 5 })],
    ])("leaves %s as it was saved", async (_name, make) => {
      const source = make();
      const emptyTakeId = store.book.takeId;
      const before = JSON.parse(JSON.stringify(store.book.phrases));
      const opened = store.openPhrase(source.id)!;
      await settle();

      // The controls moved to the phrase.
      expect(useMusicStore().currentKey).toBe(source.context.key);
      expect(useMusicStore().currentMode).toBe(source.context.mode);
      expect(useInstrumentStore().currentInstrument).toBe(source.context.instrument);
      // Same take, same notes and context as the source: no re-skin, no snapshot to re-skin from.
      expect(store.book.takeId).toBe(opened.id);
      expect(store.takeNotes).toEqual(source.notes);
      expect(store.takeContext).toEqual({ ...source.context, bpm: store.takeContext.bpm });
      expect(store.take.modeBase).toBeUndefined();
      // No split: the copy replaces the empty take, and every other phrase is untouched.
      expect(store.book.phrases.map((phrase) => phrase.id).sort())
        .toEqual([...before.map((phrase: { id: string }) => phrase.id).filter((id: string) => id !== emptyTakeId), opened.id].sort());
      for (const phrase of before) if (phrase.id !== emptyTakeId) expect(store.findPhrase(phrase.id)).toEqual(phrase);
      expect(store.book.recorder.origin).toBe("kept");
      // What reaches disk is the copy exactly as opened, not a re-skinned one.
      const saved = JSON.parse(localStorage.getItem("phrases")!).data;
      const savedTake = saved.book.phrases.find((phrase: { id: string }) => phrase.id === opened.id)!;
      expect(savedTake.notes).toEqual(source.notes);
      expect(savedTake.modeBase).toBeUndefined();
    });
  });

  describe("a phrase recorded on a sound the worklet cannot render", () => {
    function keptOn(instrument: string, id: string) {
      const source = JSON.parse(JSON.stringify(libraryPhrases.find((phrase) => phrase.id === "pattern-twinkle-1")!));
      source.id = id;
      source.shelf = "kept";
      source.context.instrument = instrument;
      store.book.phrases.push(source);
      return source;
    }

    it.each([["kawai", "piano"], ["steinway", "piano"], ["supersaw", "sawtooth"], ["pulse", "square"], ["z_sine", "sine"]])(
      "opens on the nearest working sound: %s becomes %s",
      async (dead, alive) => {
        const source = keptOn(dead, `dead-${dead}`);
        const notes = JSON.parse(JSON.stringify(source.notes));
        store.openPhrase(source.id);
        await nextTick();
        await nextTick();
        expect(useInstrumentStore().currentInstrument).toBe(alive);
        // The copy on the desk will Play on the working sound; its notes are untouched.
        expect(store.takeContext.instrument).toBe(alive);
        expect(store.takeNotes.map((note) => note.note)).toEqual(notes.map((note: { note: string }) => note.note));
        // The kept phrase itself keeps the id it was recorded on.
        expect(store.book.phrases.find((phrase) => phrase.id === source.id)!.context.instrument).toBe(dead);
      },
    );

    it("brings a take left on the desk across a reload back on the working sound", () => {
      playPhrase(store, "before", START);
      keptOn("kawai", "dead-kept");
      const state = JSON.parse(JSON.stringify({ book: store.book, isRecordingEnabled: true }));
      state.book.phrases.find((phrase: { id: string }) => phrase.id === state.book.takeId).context.instrument = "kawai";
      store.$dispose();
      localStorage.setItem("phrases", serializePatternsState(state));
      const pinia = createTestPinia().use(piniaPluginPersistedstate);
      createApp({}).use(pinia);
      setActivePinia(pinia);
      useVisualConfigStore().updateConfig("codeStrip", { bpm: 120 });
      store = usePhrasesStore();
      expect(store.takeContext.instrument).toBe("piano");
      expect(store.takeNotes).toHaveLength(3);
      // Only the desk's copy moves; a kept phrase keeps the id it was recorded on.
      expect(store.book.phrases.find((phrase) => phrase.id === "dead-kept")!.context.instrument).toBe("kawai");
    });

    it("leaves a saved Loop's pattern on its own sound across a reload, even on the desk (rule 3, BJS-572)", () => {
      playPhrase(store, "before", START);
      const state = JSON.parse(JSON.stringify({ book: store.book, isRecordingEnabled: true }));
      state.book.phrases.find((phrase: { id: string }) => phrase.id === state.book.takeId).context.instrument = "kawai";
      state.book.loops.push({ id: "loop-1", name: "Loop 1", createdAt: START, updatedAt: START,
        members: [{ phraseId: state.book.takeId, offsetBars: 0, lengthBars: 1, muted: false, pinned: false, rate: 1 }] });
      store.$dispose();
      localStorage.setItem("phrases", serializePatternsState(state));
      const pinia = createTestPinia().use(piniaPluginPersistedstate);
      createApp({}).use(pinia);
      setActivePinia(pinia);
      useVisualConfigStore().updateConfig("codeStrip", { bpm: 120 });
      store = usePhrasesStore();
      expect(store.isLoopOwned(store.takeId)).toBe(true);
      expect(store.takeContext.instrument).toBe("kawai");
      expect(store.takeNotes).toHaveLength(3);
    });

    it("reopens a Recent phrase in place on the working sound", async () => {
      const source = keptOn("kawai", "dead-recent");
      source.shelf = "recent";
      source.closedAt = START;
      store.openPhrase(source.id);
      await nextTick();
      await nextTick();
      expect(useInstrumentStore().currentInstrument).toBe("piano");
      expect(store.takeContext.instrument).toBe("piano");
    });
  });

  it("re-skins an untouched loaded take when the key changes", async () => {
    const phrase = libraryPhrases.find((candidate) => candidate.context.key === "C")
      ?? libraryPhrases[0];
    store.openPhrase(phrase.id);
    await nextTick();
    const music = useMusicStore();
    const nextKey = phrase.context.key === "D" ? "E" : "D";
    music.setKey(nextKey);
    await nextTick();
    expect(store.takeContext.key).toBe(nextKey);
    expect(store.takeNotes[0].note).not.toBe(phrase.notes[0].note);
  });

  it("remaps the original loaded melody through repeated mode/key/octave changes", async () => {
    const twinkle = libraryPhrases.find((phrase) => phrase.id === "pattern-twinkle-1")!;
    store.openPhrase(twinkle.id);
    await nextTick();
    const original = JSON.parse(JSON.stringify(store.takeNotes));
    const music = useMusicStore();
    music.setMode("major pentatonic");
    await nextTick();
    expect(store.takeNotes[2]).toMatchObject({ note: "D5", scaleIndex: 3 });
    music.setMode("minor pentatonic");
    music.setKey("A#");
    useKeyboardDrawerStore().setMainOctave(twinkle.context.octave + 1);
    await nextTick();
    music.setMode(twinkle.context.mode);
    music.setKey(twinkle.context.key);
    useKeyboardDrawerStore().setMainOctave(twinkle.context.octave);
    await nextTick();
    expect(store.takeNotes).toEqual(original);
    expect(twinkle.notes).toEqual(original);
  });

  it("restores borrowed notes after saving and hydrating a remapped take", async () => {
    const twinkle = libraryPhrases.find((phrase) => phrase.id === "pattern-twinkle-1")!;
    const source = JSON.parse(JSON.stringify(twinkle));
    source.id = "borrowed-source";
    source.shelf = "kept";
    source.notes[0] = {
      ...source.notes[0], note: "G#4", octave: 4, pitchClassIndex: 8,
      scaleIndex: -1, scaleDegree: 0, isBorrowed: true,
    };
    store.book.phrases.push(source);
    store.openPhrase(source.id);
    await nextTick();
    const original = JSON.parse(JSON.stringify(store.takeNotes));
    useMusicStore().setMode("minor pentatonic");
    await nextTick();
    const saved = serializePatternsState({ book: store.book, isRecordingEnabled: true });
    store.$dispose();
    localStorage.setItem("phrases", saved);
    const pinia = createTestPinia().use(piniaPluginPersistedstate);
    createApp({}).use(pinia);
    setActivePinia(pinia);
    useMusicStore().setKey(source.context.key);
    useMusicStore().setMode("minor pentatonic");
    useKeyboardDrawerStore().setMainOctave(source.context.octave);
    store = usePhrasesStore();
    expect(store.takeContext.mode).toBe("minor pentatonic");
    expect(store.take.modeBase).toBeDefined();
    useMusicStore().setMode(source.context.mode);
    await nextTick();
    expect(store.takeNotes).toEqual(original);
  });

  describe("a damaged list of recorded note IDs", () => {
    beforeEach(() => { vi.stubGlobal("indexedDB", new IDBFactory()); });
    afterEach(() => { vi.unstubAllGlobals(); });

    function reload() {
      store.$dispose();
      setActivePinia(createTestPinia());
      useVisualConfigStore().updateConfig("codeStrip", { bpm: 120 });
      store = usePhrasesStore();
    }

    async function openDamagedCopy(ids: unknown, addedAfterRemap = false) {
      playPhrase(store, "before", START);
      const keptId = store.keepTake()!;
      store.openPhrase(keptId);
      await nextTick();
      if (addedAfterRemap) {
        useMusicStore().setKey("D");
        await nextTick();
        expect(store.take.modeBase?.notes).toHaveLength(3);
        tap(store, "extra", 1, START + 1000);
        await nextTick();
      }
      const saved = JSON.parse(localStorage.getItem("phrases")!);
      saved.data.book.recorder.liveNoteIds = ids;
      const raw = JSON.stringify(saved, null, 1);
      localStorage.setItem("phrases", raw);
      reload();
      return { raw, keptId, copyId: saved.data.book.takeId };
    }

    it("records into a Kept copy, backs up the damaged bytes and files the edit after reload", async () => {
      const { raw, keptId, copyId } = await openDamagedCopy({});
      expect(store.takeId).toBe(copyId);
      expect(store.lastLiveNoteId).toBeNull();
      expect(store.isTakeTouched).toBe(false);
      const later = START + 60_000;
      tap(store, "after", 1, later);
      expect(store.takeNotes).toHaveLength(4);
      const added = store.takeNotes[3];
      expect(added.pressTime).toBe(800);
      expect(store.lastLiveNoteId).toBe(added.id);
      expect(store.isTakeTouched).toBe(true);
      expect(store.book.recorder).toMatchObject({
        origin: "kept", baseDuration: 800, liveNoteIds: [added.id], edited: true, lastReleaseWall: later + 200,
      });

      await nextTick();
      expect(localStorage.getItem("phrases")).toBe(raw);
      await bindingFor("phrases")!.settled();
      expect(await listPhraseBackups()).toMatchObject([{ label: "unreadable", raw }]);
      reload();
      expect(store.takeId).toBe(copyId);
      expect(store.lastLiveNoteId).toBe(added.id);
      expect(store.book.recorder.lastReleaseWall).toBeNull();
      store.startBlankTake();
      expect(store.findPhrase(copyId)?.shelf).toBe("recent");
      expect(store.findPhrase(copyId)?.notes[3]).toEqual(added);
      expect(store.findPhrase(keptId)?.notes).toHaveLength(3);
    });

    it("keeps every recorded note when controls change after ID recovery", async () => {
      await openDamagedCopy(null, true);
      const ids = store.takeNotes.map(note => note.id);
      expect(ids).toHaveLength(4);
      useMusicStore().setKey("E");
      await nextTick();
      await bindingFor("phrases")!.settled();
      expect(store.takeNotes.map(note => note.id)).toEqual(ids);
      reload();
      expect(store.takeNotes.map(note => note.id)).toEqual(ids);
    });

    it.each([true, false])("rechecks queued edits when a pending backup fails (Undo %s)", async (undo) => {
      const { keptId, raw } = await openDamagedCopy({});
      const request = { error: new Error("blocked"), onerror: () => {} };
      const open = vi.fn((): typeof request => { throw new Error("unexpected retry"); }).mockReturnValueOnce(request);
      vi.stubGlobal("indexedDB", { open });
      tap(store, "after", 1, START + 1000);
      await nextTick();
      expect(open).toHaveBeenCalledOnce();
      if (undo) store.undoLastNote();
      store.renamePhrase(keptId, "While waiting");
      await nextTick();
      expect(localStorage.getItem("phrases")).toBe(raw);
      request.onerror();
      await bindingFor("phrases")!.settled();
      expect(open).toHaveBeenCalledOnce();
      if (undo) {
        expect(store.shelfNotice).toBeNull();
        expect(JSON.parse(localStorage.getItem("phrases")!).data.book.recorder.liveNoteIds).toEqual({});
        reload();
        expect(store.findPhrase(keptId)?.name).toBe("While waiting");
      } else {
        expect(store.shelfNotice).toBe("failed");
        expect(localStorage.getItem("phrases")).toBe(raw);
        expect(store.takeNotes).toHaveLength(4);
      }
    });

    it("saves unrelated edits after undoing a repair whose backup failed", async () => {
      const { keptId, raw } = await openDamagedCopy({});
      vi.stubGlobal("indexedDB", undefined);
      tap(store, "after", 1, START + 1000);
      await nextTick();
      await bindingFor("phrases")!.settled();
      expect(localStorage.getItem("phrases")).toBe(raw);
      expect(store.shelfNotice).toBe("failed");

      store.undoLastNote();
      store.renamePhrase(keptId, "After undo");
      await nextTick();
      await bindingFor("phrases")!.settled();
      const saved = localStorage.getItem("phrases")!;
      expect(JSON.parse(saved).data.book.recorder.liveNoteIds).toEqual({});
      expect(store.shelfNotice).toBeNull();
      reload();
      expect(store.findPhrase(keptId)?.name).toBe("After undo");
      expect(store.takeNotes).toHaveLength(3);

      vi.stubGlobal("indexedDB", new IDBFactory());
      tap(store, "retry", 2, START + 2000);
      await nextTick();
      await bindingFor("phrases")!.settled();
      expect(await listPhraseBackups()).toMatchObject([{ label: "unreadable", raw: saved }]);
    });

    it.each([null, "bad", undefined])("preserves %s on unrelated saves and retries a refused repair", async (ids) => {
      const { keptId } = await openDamagedCopy(ids);
      vi.stubGlobal("indexedDB", undefined);
      store.renamePhrase(keptId, "Keep this");
      await nextTick();
      const before = localStorage.getItem("phrases")!;
      const book = JSON.parse(before).data.book;
      expect(book.phrases.find((phrase: { id: string }) => phrase.id === keptId).name).toBe("Keep this");
      expect(book.recorder.liveNoteIds).toBe(ids);

      tap(store, "after", 1, START + 1000);
      await nextTick();
      await bindingFor("phrases")!.settled();
      expect(store.shelfNotice).toBe("failed");
      expect(localStorage.getItem("phrases")).toBe(before);
      vi.stubGlobal("indexedDB", new IDBFactory());
      tap(store, "next", 2, START + 1500);
      await nextTick();
      await bindingFor("phrases")!.settled();
      expect(await listPhraseBackups()).toMatchObject([{ label: "unreadable", raw: before }]);
      expect(store.shelfNotice).toBeNull();
      reload();
      expect(store.takeNotes).toHaveLength(5);
      expect(store.book.recorder.liveNoteIds).toEqual(store.takeNotes.slice(3).map((note) => note.id));
      store.undoLastNote();
      expect(store.takeNotes).toHaveLength(4);
      expect(store.lastLiveNoteId).toBe(store.takeNotes[3].id);
    });
  });

  it("keeps the rests of notes played into a take restored by a reload", () => {
    playPhrase(store, "before", START);
    const saved = serializePatternsState({ book: store.book, isRecordingEnabled: true });
    store.$dispose();
    localStorage.setItem("phrases", saved);
    const pinia = createTestPinia().use(piniaPluginPersistedstate);
    createApp({}).use(pinia);
    setActivePinia(pinia);
    useVisualConfigStore().updateConfig("codeStrip", { bpm: 120 });
    store = usePhrasesStore();
    expect(store.takeNotes).toHaveLength(3);

    const later = START + 60_000;
    [0, 700, 1900].forEach((offset, index) => tap(store, `after-${index}`, 2, later + offset));

    const presses = store.takeNotes.map((note) => note.pressTime);
    expect(presses.slice(0, 3)).toEqual([0, 300, 600]);
    const resumed = presses.slice(3);
    // Input continues at the take's end, with its own rests intact.
    expect(resumed[0]).toBeGreaterThanOrEqual(800);
    expect(resumed.map((time) => time - resumed[0])).toEqual([0, 700, 1900]);
  });

  it("does not resurrect an undone loaded note on a later mode change", async () => {
    store.openPhrase("pattern-twinkle-1");
    await nextTick();
    useMusicStore().setMode("major pentatonic");
    await nextTick();
    const removed = store.takeNotes[store.takeNotes.length - 1].id;
    store.undoLastNote();
    useMusicStore().setMode("major");
    await nextTick();
    expect(store.takeNotes).toHaveLength(13);
    expect(store.takeNotes.some((note) => note.id === removed)).toBe(false);
  });

  it("keeps, renames, and deletes the source of a copy you are only looking at", async () => {
    const source = libraryPhrases[0];
    store.openPhrase(source.id);
    await nextTick();
    expect(store.isTakeTouched).toBe(false);
    const keptId = store.keepPhrase(store.takeId)!;
    expect(store.shelves.kept.map((phrase) => phrase.id)).toEqual([keptId]);

    store.openPhrase(keptId);
    await nextTick();
    store.renamePhrase(store.takeId, "Renamed source");
    expect(store.findPhrase(keptId)?.name).toBe("Renamed source");
    expect(store.deletePhrase(store.takeId)).toBe(true);
    expect(store.findPhrase(keptId)).toBeUndefined();
    expect(store.takeNotes).toEqual([]);
  });

  it("the blank slot files what you played and never churns an empty take", () => {
    const emptyId = store.takeId;
    store.startBlankTake();
    expect(store.takeId).toBe(emptyId);

    tap(store, "one", 0, START);
    const played = store.takeId;
    store.startBlankTake();
    expect(store.takeNotes).toEqual([]);
    expect(store.shelves.recent.map((phrase) => phrase.id)).toEqual([played]);
  });

  it("deletes and renames a reopened played-over copy itself, never its Kept source", async () => {
    tap(store, "k1", 0, START);
    store.keepTake();
    const keptId = store.shelves.kept[0].id;
    store.openPhrase(keptId);
    await nextTick();
    tap(store, "k2", 2, START + 1000);
    const copyId = store.takeId;
    store.startBlankTake();
    store.openPhrase(copyId);
    await nextTick();
    expect(store.take.derivedFrom?.id).toBe(keptId);

    store.renamePhrase(store.takeId, "My copy");
    expect(store.findPhrase(copyId)?.name).toBe("My copy");
    expect(store.findPhrase(keptId)?.name).toBeUndefined();

    expect(store.deletePhrase(copyId)).toBe(true);
    expect(store.findPhrase(copyId)).toBeUndefined();
    expect(store.findPhrase(keptId)).toBeDefined();
  });

  it("discards the take you played into on a confirmed delete", () => {
    playPhrase(store, "a", START);
    const doomed = store.takeId;
    expect(store.deletePhrase(doomed)).toBe(true);
    expect(store.findPhrase(doomed)).toBeUndefined();
    expect(store.takeNotes).toEqual([]);
  });

  it("round-trips the book through its serializer", () => {
    playPhrase(store, "a", START);
    store.keepTake();
    const json = serializePatternsState({ book: store.book, isRecordingEnabled: true });
    const restored = deserializePatternsState(json);
    expect(restored.book.phrases).toHaveLength(2);
    expect(restored.book.takeId).toBe(store.takeId);
  });
});

describe("phrases store migration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("reads the legacy patterns key once and leaves it in place", () => {
    vi.spyOn(Date, "now").mockReturnValue(START);
    const legacy = JSON.stringify({
      savedPatterns: [{
        id: "saved-1",
        name: "Sent last week",
        notes: [0, 1, 2].map((index) => ({
          id: `n${index}`, note: "C4", scaleDegree: 1, scaleIndex: 0, octave: 4,
          pressTime: START - 5000 + index * 300, releaseTime: START - 4800 + index * 300, duration: 200,
        })),
        key: "C", mode: "major", instrument: "piano", bpm: 120,
        createdAt: START - 5000, isSaved: true,
      }],
      loggedNotes: [],
    });
    localStorage.setItem("patterns", legacy);
    setActivePinia(createTestPinia());
    const store = usePhrasesStore();
    expect(store.shelves.kept.map((phrase) => phrase.name)).toEqual(["Sent last week"]);
    expect(localStorage.getItem("patterns")).toBe(legacy);
    store.removeEventListeners();
  });

  it("ignores the legacy key once the new one exists", () => {
    localStorage.setItem("phrases", JSON.stringify({}));
    localStorage.setItem("patterns", JSON.stringify({ savedPatterns: [{ id: "x", notes: [] }] }));
    setActivePinia(createTestPinia());
    const store = usePhrasesStore();
    expect(store.shelves.kept).toEqual([]);
    store.removeEventListeners();
  });
});
