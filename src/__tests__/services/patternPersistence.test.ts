import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { createApp, nextTick, reactive } from "vue";
import { IDBFactory } from "fake-indexeddb";
import { usePhrasesStore } from "@/stores/phrases";
import { createLooper, join, openLoop, saveLoop } from "@/domain/looper";
import {
  deserializePatternsState,
  serializePatternsState,
} from "@/services/patternPersistence";
import { PHRASE_FORMAT_VERSION } from "@/services/phrasePersistence";

function createStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

function createNote(index: number) {
  return {
    id: `note-${index}`,
    note: index % 2 ? "D4" : "C4",
    scaleDegree: (index % 7) + 1,
    scaleIndex: index % 7,
    pitchClassIndex: index % 2 ? 2 : 0,
    octave: 4,
    frequency: index % 2 ? 293.66 : 261.63,
    velocity: 0.8,
    pressTime: index * 500,
    releaseTime: index * 500 + 300,
    duration: 300,
  };
}

describe("pattern persistence serializer", () => {
  let storage: ReturnType<typeof createStorage>;
  let restoreLocalStorage: () => void;

  beforeEach(() => {
    storage = createStorage();
    const previous = window.localStorage;
    Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("indexedDB", new IDBFactory());
    restoreLocalStorage = () => {
      Object.defineProperty(window, "localStorage", { configurable: true, value: previous });
      vi.unstubAllGlobals();
    };
  });

  afterEach(() => restoreLocalStorage());

  function makeStore() {
    const pinia = createPinia();
    createApp({}).use(pinia);
    setActivePinia(pinia);
    return usePhrasesStore();
  }

  it("round-trips nested reactive phrase state with JSON shape", () => {
    const state = reactive({ book: { phrases: [{ id: "phrase-1", notes: [createNote(0)] }] } });
    const optimized = serializePatternsState(state);
    expect(JSON.parse(optimized)).toEqual(JSON.parse(JSON.stringify(state)));
    expect(optimized).not.toContain("__v_");
  });

  it("hydrates and persists the phrases store through Pinia", async () => {
    const seed = makeStore();
    seed.take.notes.push(...Array.from({ length: 512 }, (_, index) => createNote(index)));
    seed.book.phrases.push({ ...seed.take, id: "kept-1", shelf: "kept", notes: [createNote(1)] });
    const existing = serializePatternsState({ book: seed.book, isRecordingEnabled: true });
    seed.removeEventListeners();
    storage.setItem("phrases", JSON.stringify({ $version: PHRASE_FORMAT_VERSION, data: JSON.parse(existing) }));

    const store = makeStore();
    expect(store.takeNotes).toHaveLength(512);
    store.take.notes.push(createNote(512));
    store.take.notes[0].velocity = 0.5;
    store.take.notes.splice(1, 0, createNote(513));
    store.book.phrases.find((phrase) => phrase.id === "kept-1")!.name = "Persisted replacement";
    await nextTick();

    const persisted = storage.getItem("phrases");
    expect(persisted).not.toBeNull();
    const parsed = JSON.parse(persisted!).data;
    expect(parsed).toEqual(JSON.parse(JSON.stringify({ book: store.book, isRecordingEnabled: store.isRecordingEnabled })));
    expect(persisted).not.toContain("__v_");
    expect(parsed.book.phrases.find((phrase: { id: string }) => phrase.id === store.takeId).notes).toHaveLength(514);
    expect(parsed.book.phrases.find((phrase: { id: string }) => phrase.id === store.takeId).notes[0].velocity).toBe(0.5);
    expect(parsed.book.phrases.find((phrase: { id: string }) => phrase.id === "kept-1").name).toBe("Persisted replacement");
    store.removeEventListeners();
  });

  it.each([null, 0])("records across a damaged entry (%s) without losing onset order", async (entry) => {
    const seed = makeStore();
    const book = JSON.parse(serializePatternsState(seed.book));
    book.phrases[0].notes = [createNote(1), entry];
    storage.setItem("phrases", JSON.stringify({ $version: PHRASE_FORMAT_VERSION, data: { book, isRecordingEnabled: true } }));
    seed.$dispose();

    const store = makeStore();
    try {
      const detail = { noteId: "new", noteName: "C4", solfegeIndex: 0, octave: 4, frequency: 261.63, velocity: 0.8 };
      store.handleNotePressed(new CustomEvent("note-played", { detail: { ...detail, timestamp: 1000 } }));
      store.handleNoteReleased(new CustomEvent("note-released", { detail: { ...detail, timestamp: 1100 } }));
      await nextTick();
      const saved = JSON.parse(storage.getItem("phrases")!).data.book;
      expect(saved.phrases[0].notes).toEqual([
        expect.objectContaining({ note: "C4", pressTime: 0, duration: 100 }),
        createNote(1), entry,
      ]);
      expect(saved.recorder.liveNoteIds).toEqual([saved.phrases[0].notes[0].id]);
    } finally {
      store.$dispose();
    }
  });

  it("autosaves isolated note edits, including nested curves and same-id replacements", async () => {
    const store = makeStore();
    const savedTake = () => JSON.parse(storage.getItem("phrases")!).data.book.phrases[0];
    try {
      store.take.notes.push({
        ...createNote(0),
        articulation: { attack: 0.01, decay: 0.1, sustain: 1, release: 0.2 },
        pitchExpression: [{ timeMs: 0, cents: 0 }, { timeMs: 100, cents: 10 }],
      });
      store.take.modeBase = { notes: [createNote(0)], context: store.takeContext };
      await nextTick();

      store.take.notes[0].articulation!.release = 0.4;
      await nextTick();
      expect(savedTake().notes[0].articulation.release).toBe(0.4);

      store.take.notes[0].pitchExpression![1].cents = 25;
      await nextTick();
      expect(savedTake().notes[0].pitchExpression[1].cents).toBe(25);

      store.take.modeBase.notes[0].velocity = 0.3;
      await nextTick();
      expect(savedTake().modeBase.notes[0].velocity).toBe(0.3);

      store.take.notes[0] = createNote(0);
      await nextTick();
      expect(savedTake().notes[0]).toEqual(createNote(0));
      store.take.notes[0].velocity = 0.6;
      await nextTick();
      expect(savedTake().notes[0].velocity).toBe(0.6);
    } finally {
      store.$dispose();
    }
  });

  it.each([
    { field: "notes", entry: 0 },
    { field: "modeBase", entry: 0 },
    { field: "modeBase", entry: null },
    { field: "liveNoteIds", entry: {} },
  ])("autosaves unrelated edits after loading malformed $field ($entry)", async ({ field, entry }) => {
    const seed = makeStore();
    const kept = { ...seed.take, id: "kept-1", shelf: "kept", notes: [createNote(1)] };
    const book = JSON.parse(serializePatternsState({ ...seed.book, phrases: [seed.take, kept] }));
    if (field === "notes") book.phrases[0] = { ...book.phrases[0], number: 1, notes: [entry] };
    if (field === "modeBase") book.phrases[0].modeBase = { context: seed.takeContext, notes: [entry] };
    if (field === "liveNoteIds") book.recorder.liveNoteIds = entry;
    storage.setItem("phrases", JSON.stringify({ $version: PHRASE_FORMAT_VERSION, data: { book, isRecordingEnabled: true } }));
    seed.$dispose();

    const store = makeStore();
    try {
      // Let desk recovery finish so only this nested edit can trigger the save.
      await nextTick();
      await nextTick();
      store.book.phrases.find((phrase) => phrase.id === kept.id)!.notes[0].velocity = 0.3;
      await nextTick();
      const saved = () => JSON.parse(storage.getItem("phrases")!).data.book;
      expect(saved().phrases[1].notes[0].velocity).toBe(0.3);
      const id = store.library[0].id;
      expect(store.renamePhrase(id, "New name")).toBe(true);
      await nextTick();
      expect(saved().libraryNames[id]).toBe("New name");
      expect(saved().phrases[0]).toEqual(book.phrases[0]);
      expect(saved().recorder.liveNoteIds).toEqual(book.recorder.liveNoteIds);
    } finally {
      store.$dispose();
    }
  });

  it("leaves malformed persisted JSON on safe defaults and allows a later save", async () => {
    storage.setItem("phrases", "{ malformed");
    const store = makeStore();
    expect(() => deserializePatternsState("{ malformed")).toThrow();
    expect(store.takeNotes).toEqual([]);
    expect(store.book.phrases).toHaveLength(1);
    expect(store.isRecordingEnabled).toBe(true);

    store.take.notes.push(createNote(0));
    await nextTick();
    // The unreadable bytes are backed up to IndexedDB first; the save lands after.
    await vi.waitFor(() => expect(storage.getItem("phrases")).not.toBe("{ malformed"));
    const parsed = JSON.parse(storage.getItem("phrases")!).data;
    expect(parsed.book.phrases[0].notes[0].id).toBe("note-0");
    store.removeEventListeners();
  });

  it("round-trips saved Loop pointers and all membership controls through Pinia persistence", async () => {
    const seed = makeStore();
    seed.book.phrases.push({ ...seed.take, id: "recent-loop-member", shelf: "recent", notes: [createNote(0)], duration: 4000 });
    const looper = createLooper();
    const member = join(looper, seed.book.phrases[1], { kind: "played", phraseOriginBars: 10 });
    Object.assign(member, { offsetBars: -0.375, muted: true, pinned: true, rate: 0.5 });
    const id = saveLoop(seed.book, looper, "Together", 1000, () => "loop-1")!;
    const serialized = serializePatternsState({ book: seed.book, isRecordingEnabled: true });
    const saved = JSON.parse(serialized).book.loops;
    seed.removeEventListeners();
    // The seed is a previous session: it saves nothing more over what it left.
    seed.$dispose();
    storage.setItem("phrases", serialized);

    const store = makeStore();
    expect(store.book.loops).toEqual(saved);
    expect(openLoop(store.book, id)!.members).toEqual([member]);
    store.book.loops[0].name = "Persisted Loop";
    await nextTick();
    // The unversioned bytes are backed up to IndexedDB first; the versioned save lands after.
    const loopsOnDisk = () => JSON.parse(storage.getItem("phrases")!).data?.book.loops;
    await vi.waitFor(() => expect(loopsOnDisk()?.[0]?.name).toBe("Persisted Loop"));
    expect(loopsOnDisk()[0]).toEqual({ ...saved[0], name: "Persisted Loop" });
    expect(loopsOnDisk()[0].members[0]).not.toHaveProperty("notes");
    store.removeEventListeners();
  });

  it("migrates older stored phrase books without loops to an empty Loop list", () => {
    const seed = makeStore();
    seed.book.phrases.push({ ...seed.take, id: "old-kept", shelf: "kept", notes: [createNote(0)] });
    const legacy = JSON.parse(serializePatternsState({ book: seed.book, isRecordingEnabled: false }));
    delete legacy.book.loops;
    const serialized = JSON.stringify(legacy);
    seed.removeEventListeners();
    expect(deserializePatternsState(serialized).book).toEqual({ ...legacy.book, loops: [] });
    storage.setItem("phrases", serialized);
    const store = makeStore();
    expect(store.book.loops).toEqual([]);
    expect(store.book.phrases.find((phrase) => phrase.id === "old-kept")?.notes).toHaveLength(1);
    expect(store.isRecordingEnabled).toBe(false);
    store.removeEventListeners();
  });
});
