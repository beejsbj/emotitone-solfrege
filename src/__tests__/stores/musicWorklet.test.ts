import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia, type Pinia } from "pinia";
import type { LiveExpressionOwner, LiveVoiceEvent } from "@/audio/liveRenderer";

vi.unmock("@/services/music");
vi.unmock("@/data");
const worklet = vi.hoisted(() => ({
  listener: undefined as undefined | {
    onEvent(event: LiveVoiceEvent): void;
    onPlan(events: LiveVoiceEvent[]): void;
    onExpressionOwner(change: LiveExpressionOwner): void;
    onOwnerEnded(ownerId: string): void;
    onError(error: unknown): void;
    onRendererReset(): void;
  },
  engine: { setPitchBend: vi.fn(), setGain: vi.fn(), press: vi.fn(), release: vi.fn(), configure: vi.fn(), clear: vi.fn(), dispose: vi.fn() },
  unsubscribe: vi.fn(),
}));
vi.mock("@/services/livePlayback", () => ({
  getLivePlayback: vi.fn(() => worklet.engine),
  waitForLivePlayback: vi.fn(),
  subscribeLivePlayback: vi.fn(listener => { worklet.listener = listener; return worklet.unsubscribe; }),
  needsLivePlaybackPreparation: vi.fn(() => false),
}));

import { usePerformerStore } from "@/stores/performer";
import { useKeyboardDrawerStore } from "@/stores/keyboardDrawer";
import { useMusicStore } from "@/stores/music";
import { usePhrasesStore } from "@/stores/phrases";
import { useVisualConfigStore } from "@/stores/visualConfig";
import { useInstrumentStore } from "@/stores/instrument";
import { getAudioContext } from "@/services/audioRuntime";
import { manageAudioLifecycle, onAudioRunning } from "@/services/audioLifecycle";
import { getLivePlayback, waitForLivePlayback } from "@/services/livePlayback";
import { SCHEDULED_LIVE_MIDI_EVENT } from "@/services/livePerformance";

const EPOCH = 1_800_000_000_000;
let pinia: Pinia;
let context: AudioContext;
let recorderStore: ReturnType<typeof usePhrasesStore> | undefined;
const elapsed = () => Date.now() - EPOCH;
function events(type: string) {
  return vi.mocked(window.dispatchEvent).mock.calls
    .map(([event]) => event as CustomEvent).filter(event => event.type === type).map(event => event.detail);
}
function event(ownerId: string, noteId: string, phase: "attack" | "release", at: number, pitch = 60): LiveVoiceEvent {
  return { ownerId, noteId, phase, at, pitch, instrumentId: "piano", style: "repeat" };
}
function recorder() {
  vi.spyOn(window, "addEventListener");
  recorderStore = usePhrasesStore();
  const handlers = new Map<string, EventListener>();
  for (const [type, listener] of vi.mocked(window.addEventListener).mock.calls) {
    if (type === "note-played" || type === "note-released" || type === "note-expression") handlers.set(type, listener as EventListener);
  }
  vi.mocked(window.dispatchEvent).mockImplementation(event => { handlers.get(event.type)?.(event); return true; });
  return recorderStore;
}

beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(EPOCH);
  vi.mocked(getLivePlayback).mockReturnValue(worklet.engine as never);
  vi.spyOn(window, "dispatchEvent");
  vi.spyOn(performance, "now").mockImplementation(() => 1000 + elapsed());
  context = Object.assign(new EventTarget(), {
    state: "running",
    getOutputTimestamp: () => ({ contextTime: 12, performanceTime: 1200 }),
  }) as unknown as AudioContext;
  Object.defineProperty(context, "currentTime", { configurable: true, get: () => 12 + elapsed() / 1000 });
  vi.mocked(getAudioContext).mockReturnValue(context);
  pinia = createPinia(); setActivePinia(pinia);
  // Renderer events and expected envelopes below use piano's percussive
  // articulation. Pin it instead of inheriting the app default instrument.
  useInstrumentStore().currentInstrument = "piano";
  useVisualConfigStore().updateConfig("codeStrip", { bpm: 120 });
});
afterEach(() => {
  recorderStore?.removeEventListeners();
  recorderStore = undefined;
  disposePinia(pinia);
  vi.clearAllTimers(); vi.restoreAllMocks(); vi.useRealTimers();
});

describe("music store production worklet integration", () => {
  it('records performed velocity through the worklet path', async () => {
    const phrases = recorder();
    const music = useMusicStore();
    for (const [index, velocity] of [19 / 127, 113 / 127].entries()) {
      const owner = await music.attackExactPitch('C4', () => false, velocity);
      expect(owner).toBeTruthy();
      worklet.listener!.onEvent({ ...event(owner!, `velocity-${index}`, 'attack', 12 + index * .3), velocity });
      worklet.listener!.onEvent({ ...event(owner!, `velocity-${index}`, 'release', 12 + index * .3 + .2), velocity });
      await music.releaseNote(owner!);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(phrases.takeNotes.map(note => note.velocity)).toEqual([19 / 127, 113 / 127]);
    expect(events('note-played').map(event => event.velocity)).toEqual([19 / 127, 113 / 127]);
  });

  it.each(["suspended", "interrupted"])("resumes once per wake event including holdPitch from %s", async state => {
    Object.defineProperty(context, "state", { configurable: true, value: state, writable: true });
    let finish!: () => void;
    context.resume = vi.fn(() => new Promise<void>(resolve => { finish = () => {
      Object.assign(context, { state: "running" });
      context.dispatchEvent(new Event("statechange"));
      resolve();
    }; }));
    const stop = manageAudioLifecycle(context, { isSounding: () => false });
    const music = useMusicStore();
    try {
      for (const [index, type] of ["pointerdown", "keydown", "touchend", "visibilitychange"].entries()) {
        Object.assign(context, { state });
        let pending!: ReturnType<typeof music.attackExactPitch>;
        const press = () => { pending = music.attackExactPitch("C4"); };
        document.addEventListener(type, press, { once: true });
        document.dispatchEvent(new Event(type));
        expect(context.resume).toHaveBeenCalledTimes(index + 1);
        expect(worklet.engine.press).toHaveBeenCalledTimes(index);
        finish();
        const owner = await pending;
        expect(worklet.engine.press).toHaveBeenCalledTimes(index + 1);
        await music.releaseNote(owner!);
      }
    } finally { stop(); }
  });

  it("keeps the first note waiting through an interruption during bank recovery", async () => {
    Object.assign(context, { state: "interrupted" });
    let finishResume!: () => void;
    context.resume = vi.fn(() => new Promise<void>(resolve => { finishResume = () => {
      Object.assign(context, { state: "running" }); resolve();
    }; }));
    let finishBanks!: () => void;
    const rebuilding = new Promise<void>(resolve => { finishBanks = resolve; });
    let banksReady = false;
    const stopRecovery = onAudioRunning(context, () => banksReady ? undefined : rebuilding);
    const stop = manageAudioLifecycle(context, { isSounding: () => false });
    const music = useMusicStore();
    try {
      const first = music.attackExactPitch("C4");
      finishResume();
      await vi.advanceTimersByTimeAsync(0);
      Object.assign(context, { state: "interrupted" });
      context.dispatchEvent(new Event("statechange"));
      document.dispatchEvent(new Event("pointerdown"));
      const second = music.attackExactPitch("E4");
      banksReady = true;
      finishBanks();
      await vi.advanceTimersByTimeAsync(0);
      expect(context.resume).toHaveBeenCalledTimes(2);
      expect(worklet.engine.press).not.toHaveBeenCalled();
      finishResume();
      const owners = await Promise.all([first, second]);
      expect(context.state).toBe("running");
      expect(worklet.engine.press.mock.calls).toEqual([
        [owners[0], [{ pitch: 60, instrumentId: "piano" }]],
        [owners[1], [{ pitch: 64, instrumentId: "piano" }]],
      ]);
      for (const owner of owners) await music.releaseNote(owner!);
    } finally { stop(); stopRecovery(); }
  });

  it("never idles a held worklet input even when its output is silent", async () => {
    context.suspend = vi.fn().mockResolvedValue(undefined);
    const stop = manageAudioLifecycle(context, { isSounding: () => false });
    const music = useMusicStore();
    try {
      const owner = await music.attackExactPitch("C4");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(context.suspend).not.toHaveBeenCalled();
      await music.releaseNote(owner!);
      await vi.advanceTimersByTimeAsync(30_250);
      expect(context.suspend).toHaveBeenCalledOnce();
    } finally { stop(); }
  });

  it.each(["suspended", "interrupted"])("waits for %s recovery before submitting the first attack", async state => {
    Object.defineProperty(context, "state", { configurable: true, value: state, writable: true });
    let finish!: () => void;
    context.resume = vi.fn(() => new Promise<void>(resolve => { finish = () => {
      Object.defineProperty(context, "state", { value: "running" }); resolve();
    }; }));
    const music = useMusicStore();
    const pending = music.attackExactPitch("C4");
    expect(worklet.engine.press).not.toHaveBeenCalled();
    finish();
    const owner = await pending;
    expect(worklet.engine.press).toHaveBeenCalledWith(owner, [{ pitch: 60, instrumentId: "piano" }]);
    await music.releaseNote(owner!);
  });

  function suspendUntilResumed() {
    Object.defineProperty(context, "state", { configurable: true, value: "suspended" });
    let resume!: () => void;
    context.resume = () => new Promise<void>(resolve => { resume = () => {
      Object.defineProperty(context, "state", { value: "running" }); resolve();
    }; });
    return () => resume();
  }

  it.each(["exact", "degree"])("keeps the %s pitch identity from before recovery", async input => {
    const music = useMusicStore(); const phrases = recorder();
    music.setKey("C"); music.setMode("major");
    const resume = suspendUntilResumed();
    const pending = input === "exact" ? music.attackExactPitch("C4") : music.attackNoteWithOctave(0, 4);
    expect(worklet.engine.press).not.toHaveBeenCalled();
    music.setKey("D"); music.setMode("minor");
    resume();
    const owner = await pending;
    expect(worklet.engine.press).toHaveBeenCalledWith(owner, [{ pitch: 60, instrumentId: "piano" }]);
    worklet.listener!.onEvent(event(owner!, "delayed", "attack", 12));
    expect(events("note-played")[0]).toMatchObject({
      noteName: "C4", key: "C", mode: "major", keyboardOctave: 4,
      solfegeIndex: 0, solfege: { name: "Do" }, isBorrowed: false,
    });
    worklet.listener!.onEvent(event(owner!, "delayed", "release", 12.1));
    expect(phrases.take.context).toMatchObject({ key: "C", mode: "major" });
    expect(phrases.takeNotes).toMatchObject([{ note: "C4", scaleDegree: 1, scaleIndex: 0, isBorrowed: false }]);
    await music.releaseNote(owner!);
  });

  it("drops a pending attack when the instrument changes during recovery", async () => {
    const resume = suspendUntilResumed();
    const pending = useMusicStore().attackExactPitch("C4");
    useInstrumentStore().fallBackToSynth();
    resume();
    expect(await pending).toBeNull();
    expect(worklet.engine.press).not.toHaveBeenCalled();
  });

  it("drops an input released while recovery is pending", async () => {
    Object.defineProperty(context, "state", { configurable: true, value: "interrupted" });
    let finish!: () => void;
    context.resume = vi.fn(() => new Promise<void>(resolve => { finish = () => {
      Object.defineProperty(context, "state", { value: "running" }); resolve();
    }; }));
    let cancelled = false;
    const pending = useMusicStore().attackExactPitch("C4", () => cancelled);
    cancelled = true;
    finish();
    expect(await pending).toBeNull();
    expect(worklet.engine.press).not.toHaveBeenCalled();
  });

  it("records the renderer envelope and final release override as independent snapshots", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    const articulation = { attack: 0.015, decay: 0.08, sustain: 0.65, release: 0.03 };
    worklet.listener!.onEvent({ ...event(owner!, "envelope", "attack", 12), articulation });
    articulation.attack = 9;
    expect(events("note-played")[0].articulation).toEqual({ attack: 0.015, decay: 0.08, sustain: 0.65, release: 0.03 });

    const released = { attack: 0.015, decay: 0.08, sustain: 0.65, release: 0.008 };
    worklet.listener!.onEvent({ ...event(owner!, "envelope", "release", 12.05), articulation: released });
    released.release = 9;
    expect(events("note-released")[0].articulation).toEqual({ attack: 0.015, decay: 0.08, sustain: 0.65, release: 0.008 });
    expect(patterns.takeNotes[0].articulation).toEqual({ attack: 0.015, decay: 0.08, sustain: 0.65, release: 0.008 });
    expect(events("note-played")[0].articulation.release).toBe(0.03);
    await music.releaseNote(owner!);
  });

  it("retains the captured envelope if a renderer reuses its event before forced close", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    const articulation = { attack: 0.015, decay: 0.08, sustain: 0.65, release: 0.03 };
    worklet.listener!.onEvent({ ...event(owner!, "reused", "attack", 12), articulation });
    articulation.attack = 9;
    await vi.advanceTimersByTimeAsync(50);
    worklet.listener!.onError(new Error("processor stopped"));
    expect(patterns.takeNotes[0].articulation).toEqual({ attack: 0.015, decay: 0.08, sustain: 0.65, release: 0.03 });
  });

  it.each(["together", "repeat", "arp-up", "strum-up"] as const)("uses the captured %s style when renderer metadata is absent", async (style) => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent({ ...event(owner!, "fallback", "attack", 12), style });
    worklet.listener!.onEvent({ ...event(owner!, "fallback", "release", 12.1), style });
    expect(patterns.takeNotes[0].articulation).toEqual({
      attack: 0.001, decay: 0.001, sustain: 1,
      release: style === "repeat" || style === "arp-up" ? 0.03 : 0.2,
    });
    await music.releaseNote(owner!);
  });

  it("submits a prepared attack immediately and publishes it only when the worklet reports it", async () => {
    const music = useMusicStore();
    const pending = music.attackExactPitch("C4");
    expect(worklet.engine.press).toHaveBeenCalledTimes(1);
    const owner = await pending;
    expect(worklet.engine.press).toHaveBeenCalledWith(owner, [{ pitch: 60, instrumentId: "piano" }]);
    expect(events("note-played")).toEqual([]);
    expect(music.activeNotes.size).toBe(0);
    worklet.listener!.onEvent(event(owner!, "live_1", "attack", 12));
    expect(music.activeNotes.has("live_1")).toBe(true);
    expect(events("note-played")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    await music.releaseNote(owner!);
    expect(worklet.engine.release).toHaveBeenCalledWith(owner);
  });

  it("records per-owner pitch at audio time and trims gestures after a delayed release", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "bent", "attack", 12));
    await vi.advanceTimersByTimeAsync(100);
    expect(music.setNotePitchBend(owner!, 30)).toBe(true);
    expect(worklet.engine.setPitchBend).toHaveBeenLastCalledWith(owner, 30);
    await vi.advanceTimersByTimeAsync(100);
    music.setNotePitchBend(owner!, -30);
    // This note actually ended at 150ms; its release notification arrives late.
    worklet.listener!.onEvent(event(owner!, "bent", "release", 12.15));
    expect(patterns.takeNotes[0].pitchExpression).toEqual([
      { timeMs: 0, cents: 0 }, { timeMs: 100, cents: 30 },
    ]);
    await music.releaseNote(owner!);
    expect(music.setNotePitchBend(owner!, 20)).toBe(false);
  });

  it("publishes bent pitch for presentation without changing the musical note", async () => {
    const music = useMusicStore();
    const c = await music.attackExactPitch("C4");
    const g = await music.attackExactPitch("G4");
    worklet.listener!.onEvent(event(c!, "c", "attack", 12));
    worklet.listener!.onEvent(event(g!, "g", "attack", 12, 67));
    const original = { ...music.activeNotes.get("c")! };
    await vi.advanceTimersByTimeAsync(100);
    expect(music.setNotePitchBend(c!, 40)).toBe(true);
    expect(music.activeNotes.get("c")).toEqual({ ...original, pitchBendCents: 40 });
    expect(music.activeNotes.get("g")?.pitchBendCents).toBeUndefined();
    const expression = events("note-expression").at(-1);
    expect(expression).toMatchObject({ noteId: "c", cents: 40, timestamp: EPOCH + 100 });
    expect(expression.audibleAt).toBeCloseTo(1300);
    music.setNotePitchBend(c!, 0);
    expect(music.activeNotes.get("c")).toEqual({ ...original, pitchBendCents: 0 });
    expect(events("note-played")).toHaveLength(2);
  });

  it("keeps shared rhythmic expression visible and recorded after the first owner releases", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const first = await music.attackExactPitch("C4");
    const second = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(first!, "shared", "attack", 12));
    await vi.advanceTimersByTimeAsync(50);
    music.setNotePitchBend(first!, 40);
    music.setNoteGain(first!, .5);
    await vi.advanceTimersByTimeAsync(50);
    music.setNotePitchBend(second!, -20);
    music.setNoteGain(second!, 1.5);
    await music.releaseNote(first!);
    worklet.listener!.onExpressionOwner({ noteId: "shared", ownerId: second!,
      at: 12.1, cents: -20, gain: 1.5 });
    expect(music.activeNotes.get("shared")?.pitchBendCents).toBe(-20);
    expect(events("note-expression").slice(-2)).toMatchObject([
      { noteId: "shared", cents: -20, timestamp: EPOCH + 100 },
      { noteId: "shared", gain: 1.5, timestamp: EPOCH + 100 },
    ]);
    await vi.advanceTimersByTimeAsync(50);
    music.setNotePitchBend(second!, 30);
    music.setNoteGain(second!, .75);
    expect(music.activeNotes.get("shared")?.pitchBendCents).toBe(30);
    worklet.listener!.onEvent(event(first!, "shared", "release", 12.2));
    expect(patterns.takeNotes[0].pitchExpression).toEqual([
      { timeMs: 0, cents: 0 }, { timeMs: 50, cents: 40 },
      { timeMs: 100, cents: -20 }, { timeMs: 150, cents: 30 },
    ]);
    expect(patterns.takeNotes[0].gainExpression).toEqual([
      { timeMs: 0, gain: 1 }, { timeMs: 50, gain: .5 },
      { timeMs: 100, gain: 1.5 }, { timeMs: 150, gain: .75 },
    ]);
    expect(events("note-played")).toHaveLength(1);
    expect(events("note-released")).toHaveLength(1);
    expect(music.activeNotes.has("shared")).toBe(false);
  });

  it("records simultaneous pitch and gain independently with the audio clock", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "expressive", "attack", 12));
    await vi.advanceTimersByTimeAsync(100);
    expect(music.setNoteGain(owner!, 0.5)).toBe(true);
    expect(worklet.engine.setGain).toHaveBeenLastCalledWith(owner, 0.5);
    music.setNotePitchBend(owner!, 30);
    await vi.advanceTimersByTimeAsync(100);
    music.setNoteGain(owner!, 1.5);
    worklet.listener!.onEvent(event(owner!, "expressive", "release", 12.15));
    expect(patterns.takeNotes[0].gainExpression).toEqual([
      { timeMs: 0, gain: 1 }, { timeMs: 100, gain: 0.5 },
    ]);
    expect(patterns.takeNotes[0].pitchExpression).toEqual([
      { timeMs: 0, cents: 0 }, { timeMs: 100, cents: 30 },
    ]);
    await music.releaseNote(owner!);
    expect(music.setNoteGain(owner!, 1)).toBe(false);
    expect(events("note-played")).toHaveLength(1);
  });

  it("records every timestamped sample in one coalesced gesture", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "coalesced", "attack", 12));
    await vi.advanceTimersByTimeAsync(100);
    for (const [sampleTime, cents, gain] of [
      [1030, 30, 1.4], [1060, -30, .6], [1090, 30, 1.4],
    ]) {
      music.setNotePitchBend(owner!, cents, sampleTime);
      music.setNoteGain(owner!, gain, sampleTime);
    }
    worklet.listener!.onEvent(event(owner!, "coalesced", "release", 12.15));
    expect(patterns.takeNotes[0].pitchExpression).toEqual([
      { timeMs: 0, cents: 0 }, { timeMs: 30, cents: 30 },
      { timeMs: 60, cents: -30 }, { timeMs: 90, cents: 30 },
    ]);
    expect(patterns.takeNotes[0].gainExpression).toEqual([
      { timeMs: 0, gain: 1 }, { timeMs: 30, gain: 1.4 },
      { timeMs: 60, gain: .6 }, { timeMs: 90, gain: 1.4 },
    ]);
  });

  it("keeps a late timestamped reversal visible and recorded after an ordinary move", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "late", "attack", 12));
    await vi.advanceTimersByTimeAsync(100);
    music.setNotePitchBend(owner!, 30);
    music.setNoteGain(owner!, 1.5);
    await vi.advanceTimersByTimeAsync(50);
    music.setNotePitchBend(owner!, -30, 1030);
    music.setNoteGain(owner!, .5, 1030);
    music.setNotePitchBend(owner!, 20, 1060);
    music.setNoteGain(owner!, 1.25, 1060);
    expect(music.activeNotes.get("late")?.pitchBendCents).toBe(20);
    worklet.listener!.onEvent(event(owner!, "late", "release", 12.2));
    const pitch = patterns.takeNotes[0].pitchExpression!;
    const gain = patterns.takeNotes[0].gainExpression!;
    expect(pitch.map((point) => point.cents)).toEqual([0, 30, -30, 20]);
    expect(gain.map((point) => point.gain)).toEqual([1, 1.5, .5, 1.25]);
    expect(pitch.map((point) => point.timeMs)).toEqual([...pitch.map((point) => point.timeMs)].sort((a, b) => a - b));
    expect(new Set(pitch.map((point) => point.timeMs)).size).toBe(pitch.length);
    expect(events("note-expression").at(-2)).toMatchObject({ noteId: "late", cents: 20 });
  });

  it("does not publish expression for renderers without the corresponding audio control", async () => {
    vi.mocked(getLivePlayback).mockReturnValue({ ...worklet.engine,
      setPitchBend: undefined, setGain: undefined } as never);
    const music = useMusicStore();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "plain", "attack", 12));
    expect(music.setNoteGain(owner!, 0.5)).toBe(false);
    expect(music.setNotePitchBend(owner!, 30)).toBe(false);
    expect(events("note-expression")).toEqual([]);
    expect(music.activeNotes.get("plain")?.pitchBendCents).toBeUndefined();
  });

  it("captures metadata before a native renderer emits its synchronous attack", async () => {
    const music = useMusicStore();
    worklet.engine.press.mockImplementationOnce((ownerId: string) => {
      worklet.listener!.onEvent(event(ownerId, "native_sync", "attack", 12));
    });
    const owner = await music.attackExactPitch("C4");
    expect(music.activeNotes.get("native_sync")).toMatchObject({ noteName: "C4" });
    expect(events("note-played")[0]).toMatchObject({ noteName: "C4", timestamp: EPOCH });
    await music.releaseNote(owner!);
    expect(worklet.engine.release).toHaveBeenCalledWith(owner);
  });

  it("records captured borrowed pitches at audio-clock times despite delayed event delivery", async () => {
    const music = useMusicStore(); const patterns = recorder();
    music.setPlayMode("repeat:16");
    const owner = await music.attackExactPitch("F#4");
    music.setKey("G"); music.setMode("minor");
    await vi.advanceTimersByTimeAsync(600);
    worklet.listener!.onEvent(event(owner!, "live_borrowed", "attack", 12.125, 66));
    const played = events("note-played")[0];
    expect(played).toMatchObject({ noteName: "F#4", key: "C", mode: "major", isBorrowed: true,
      timestamp: EPOCH + 125, midiTimestamp: 1125, audibleAt: 1325, mirrorMidi: false });
    expect(music.getActiveNotes()[0].audibleAt).toBe(1325);
    // The attack's own audio time, exactly: the Looper places overdubs by it (BJS-493).
    expect(played.audioTime).toBe(12.125);
    worklet.listener!.onEvent(event(owner!, "live_borrowed", "release", 12.225, 66));
    expect(patterns.takeNotes.map(note => [note.note, note.pressTime, note.duration, note.isBorrowed]))
      .toEqual([["F#4", 0, 100, true]]);
    expect(events("note-released")[0]).toMatchObject({ timestamp: EPOCH + 225, midiTimestamp: 1225 });
    expect(events("note-released")[0].audibleAt).toBeCloseTo(1425);
    expect(music.activeNotes.size).toBe(0);
    await music.releaseNote(owner!);
  });

  it("records worklet pulses with the Shape captured when the input was pressed", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const instrument = useInstrumentStore();
    instrument.setSynthControl("room", 0.4);
    const owner = await music.attackExactPitch("C4");
    instrument.setSynthControl("room", 0.8);
    worklet.listener!.onEvent(event(owner!, "pulse_1", "attack", 12.01));
    worklet.listener!.onEvent(event(owner!, "pulse_1", "release", 12.02));
    worklet.listener!.onEvent(event(owner!, "pulse_2", "attack", 12.03));
    worklet.listener!.onEvent(event(owner!, "pulse_2", "release", 12.04));
    await music.releaseNote(owner!);
    expect(patterns.takeContext.shape.room).toBe(0.4);
    expect(patterns.takeNotes).toHaveLength(2);
  });

  it("retains owner context through physical release until delayed audio lifecycle is delivered", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    await music.releaseNote(owner!);
    expect(worklet.engine.release).toHaveBeenCalledTimes(1);
    // The render thread already sounded this attack before processing release,
    // but both notifications arrive after the main-thread key-up callback.
    await vi.advanceTimersByTimeAsync(300);
    worklet.listener!.onEvent(event(owner!, "live_delayed", "attack", 12.01));
    worklet.listener!.onEvent(event(owner!, "live_delayed", "release", 12.02));
    worklet.listener!.onOwnerEnded(owner!);
    expect(patterns.takeNotes.map(note => [note.pressTime, note.duration])).toEqual([[0, 10]]);
    worklet.listener!.onEvent(event(owner!, "live_stale", "attack", 12.3));
    await music.releaseNote(owner!);
    expect(events("note-played")).toHaveLength(1);
    expect(worklet.engine.release).toHaveBeenCalledTimes(1);
    expect(music.activeNotes.size).toBe(0);
  });

  it("configures a shared engine once per mode/BPM change and retains independent release ownership", async () => {
    const music = useMusicStore();
    const c = await music.attackExactPitch("C4"); const e = await music.attackExactPitch("E4");
    worklet.engine.configure.mockClear();
    music.setPlayMode("arp-up:16");
    expect(worklet.engine.configure.mock.calls).toEqual([[{ style: "arp-up", rate: 16, bpm: 120 }]]);
    useVisualConfigStore().updateConfig("codeStrip", { bpm: 90 });
    expect(worklet.engine.configure).toHaveBeenLastCalledWith({ style: "arp-up", rate: 16, bpm: 90 });
    await music.releaseNote(c!);
    expect(worklet.engine.release.mock.calls).toEqual([[c]]);
    await music.releaseNote(e!);
    expect(worklet.engine.release.mock.calls).toEqual([[c], [e]]);
  });

  it("mirrors lookahead plans to MIDI, deduplicates unchanged plans, and cancels replaced future attacks", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    const attack = event(owner!, "live_old", "attack", 12.125);
    const release = event(owner!, "live_old", "release", 12.225);
    worklet.listener!.onPlan([attack, release]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).map(detail => [detail.phase, detail.midiTimestamp]))
      .toEqual([["attack", 1125], ["release", 1225]]);
    worklet.listener!.onPlan([attack, release]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(50);
    worklet.listener!.onPlan([event(owner!, "live_new", "attack", 12.125), event(owner!, "live_new", "release", 12.225)]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).slice(2).map(detail => [detail.noteId, detail.phase, detail.midiTimestamp]))
      .toEqual([["live_old", "cancel", 1050], ["live_new", "attack", 1125], ["live_new", "release", 1225]]);
    expect(patterns.takeNotes).toEqual([]);
    expect(events("note-played")).toEqual([]);
    await music.releaseNote(owner!);
    worklet.listener!.onPlan([]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).at(-1)).toMatchObject({ noteId: "live_new", phase: "cancel" });
  });

  it("does not replay completed planned MIDI when delayed lifecycle arrives after a UI stall", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    const attack = event(owner!, "delayed_plan", "attack", 12.125);
    const release = event(owner!, "delayed_plan", "release", 12.225);
    worklet.listener!.onPlan([attack, release]);
    await vi.advanceTimersByTimeAsync(600);
    worklet.listener!.onEvent(attack);
    worklet.listener!.onPlan([release]);
    worklet.listener!.onEvent(release);
    worklet.listener!.onPlan([]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).map(detail => [detail.phase, detail.midiTimestamp]))
      .toEqual([["attack", 1125], ["release", 1225]]);
    expect(patterns.takeNotes.map(note => [note.pressTime, note.duration])).toEqual([[0, 100]]);
  });

  it("replaces changed planned edges and republishes cancelled plans without replaying lifecycle", async () => {
    const music = useMusicStore();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onPlan([event(owner!, "revised", "attack", 12.125), event(owner!, "revised", "release", 12.225)]);
    const attack = event(owner!, "revised", "attack", 12.15);
    const release = event(owner!, "revised", "release", 12.25);
    worklet.listener!.onPlan([attack, release]);
    worklet.listener!.onPlan([]);
    worklet.listener!.onPlan([attack, release]);
    worklet.listener!.onEvent(attack);
    worklet.listener!.onEvent(release);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).map(detail => detail.phase))
      .toEqual(["attack", "release", "cancel", "attack", "release", "cancel", "attack", "release"]);
  });

  it("keeps clear-all worklet releases on their actual audio lifecycle without duplicate legacy events", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "live_clear", "attack", 12));
    await vi.advanceTimersByTimeAsync(50);
    await music.releaseAllNotes();
    expect(worklet.engine.release).toHaveBeenCalledWith(owner, true); // A stop: an unstarted note is dropped.
    expect(events("note-released")).toHaveLength(0);
    worklet.listener!.onEvent(event(owner!, "live_clear", "release", 12.055));
    worklet.listener!.onOwnerEnded(owner!);
    expect(events("note-released")).toHaveLength(1);
    expect(patterns.takeNotes.map(note => note.duration)).toEqual([55]);
    expect(music.activeNotes.size).toBe(0);
  });

  it("retires the failed renderer's contact and accepts a fresh press of the same key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const performer = usePerformerStore(); const keyboard = useKeyboardDrawerStore();
    const phrases = recorder();
    const owner = "midi:port:0:60";
    const press = () => performer.press({
      owner, kind: "note", touchKey: "0_4", voices: [{ kind: "pitch", pitch: "C4" }],
    });
    const [first] = await press();
    expect(keyboard.isKeyPressed("0_4")).toBe(true);
    worklet.listener!.onEvent(event(first, "sounding", "attack", 12));
    await vi.advanceTimersByTimeAsync(50);
    worklet.listener!.onError(new Error("processor failed"));
    expect(performer.owners()).toEqual([]);
    expect(keyboard.hasActiveTouch(owner)).toBe(false);
    expect(keyboard.isKeyPressed("0_4")).toBe(false);
    expect(performer.release(owner)).toBe(false);
    expect(worklet.engine.release).not.toHaveBeenCalled();
    expect(events("note-released")).toHaveLength(1);
    expect(phrases.takeNotes.map(note => note.duration)).toEqual([50]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).map(detail => detail.phase)).toEqual(["attack", "cancel"]);

    const [next] = await press();
    expect(next).not.toBe(first);
    expect(worklet.engine.press).toHaveBeenCalledTimes(2);
    worklet.listener!.onEvent(event(worklet.engine.press.mock.calls[1][0], "fresh", "attack", 12.1));
    expect(events("note-played").map(note => note.noteId)).toEqual(["sounding", "fresh"]);
    performer.release(owner);
  });

  it("does not publish the owner when the render port fails inside press", async () => {
    const performer = usePerformerStore();
    const owner = "midi:port:0:60";
    worklet.engine.press.mockImplementationOnce(() => worklet.listener!.onRendererReset());
    const press = () => performer.press({
      owner, kind: "note", touchKey: "0_4", voices: [{ kind: "pitch", pitch: "C4" }],
    });
    expect(await press()).toEqual([]);
    expect(performer.isHeld(owner)).toBe(false);
    expect(useKeyboardDrawerStore().hasActiveTouch(owner)).toBe(false);
    expect(worklet.engine.release).not.toHaveBeenCalled();
    expect(await press()).toHaveLength(1);
    performer.release(owner);
  });

  it("retires submitted input across a reset but lets a waiting press recover", async () => {
    const performer = usePerformerStore();
    const press = (owner: string) => performer.press({
      owner, kind: "note", touchKey: "0_4", voices: [{ kind: "pitch", pitch: "C4" }],
    });
    const submitted = press("old");
    let recover!: () => void;
    vi.mocked(waitForLivePlayback).mockReturnValueOnce(new Promise<void>(resolve => { recover = resolve; }));
    const pending = press("waiting");
    expect(worklet.engine.press).toHaveBeenCalledTimes(1);
    worklet.listener!.onRendererReset();
    await submitted;
    expect(performer.owners()).toEqual(["waiting"]);
    expect(useKeyboardDrawerStore().isKeyPressed("0_4")).toBe(true);
    recover();
    expect(await pending).toHaveLength(1);
    expect(worklet.engine.press).toHaveBeenCalledTimes(2);
    expect(performer.isHeld("waiting")).toBe(true);
    performer.release("waiting");
  });

  it("closes recording and cancels current/future MIDI when the processor fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "custom_voice_id", "attack", 12));
    worklet.listener!.onPlan([event(owner!, "future_voice", "attack", 12.125)]);
    await vi.advanceTimersByTimeAsync(50);
    worklet.listener!.onError(new Error("processor failed"));
    expect(events("note-released")).toHaveLength(1);
    expect(patterns.takeNotes.map(note => note.duration)).toEqual([50]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).filter(detail => detail.phase === "cancel").map(detail => detail.noteId).sort())
      .toEqual(["custom_voice_id", "future_voice"]);
    expect(music.activeNotes.size).toBe(0);
    expect(music.isPlaying).toBe(false);
    worklet.listener!.onEvent(event(owner!, "future_voice", "attack", 12.125));
    expect(events("note-played")).toHaveLength(1);
    await music.releaseNote(owner!);
  });

  it("rejects pitches outside Tonal's MIDI range before submitting to the worklet", async () => {
    const music = useMusicStore();
    expect(await music.attackExactPitch("C10")).toBeNull();
    expect(worklet.engine.press).not.toHaveBeenCalled();
  });

  it("closes a suspended voice at the frozen audio clock despite delayed statechange and release messages", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "paused_voice", "attack", 12));
    worklet.listener!.onPlan([event(owner!, "after_pause", "attack", 12.2)]);
    await vi.advanceTimersByTimeAsync(100);
    Object.defineProperty(context, "currentTime", { configurable: true, value: 12.1 });
    Object.defineProperty(context, "state", { configurable: true, value: "suspended" });
    await vi.advanceTimersByTimeAsync(500);
    context.dispatchEvent(new Event("statechange"));
    expect(worklet.engine.release).toHaveBeenCalledWith(owner, true); // A stop: an unstarted note is dropped.
    expect(events("note-released")[0]).toMatchObject({ timestamp: EPOCH + 100, midiTimestamp: 1100 });
    expect(patterns.takeNotes.map(note => note.duration)).toEqual([100]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).filter(detail => detail.phase === "cancel").map(detail => [detail.noteId, detail.midiTimestamp]).sort())
      .toEqual([["after_pause", 1600], ["paused_voice", 1600]]);
    worklet.listener!.onEvent(event(owner!, "paused_voice", "release", 12.1));
    worklet.listener!.onEvent(event(owner!, "after_pause", "attack", 12.2));
    worklet.listener!.onOwnerEnded(owner!);
    expect(events("note-played")).toHaveLength(1);
    expect(events("note-released")).toHaveLength(1);
    expect(music.activeNotes.size).toBe(0);
  });

  it("closes recording before store disposal unsubscribes from delayed worklet events", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "disposed_voice", "attack", 12));
    worklet.listener!.onPlan([event(owner!, "disposed_future", "attack", 12.2)]);
    await vi.advanceTimersByTimeAsync(100);
    music.$dispose();
    // MessagePort responses arrive after this scope has unsubscribed.
    expect(worklet.engine.release).toHaveBeenCalledWith(owner, true); // A stop: an unstarted note is dropped.
    expect(events("note-released")).toHaveLength(1);
    expect(patterns.takeNotes.map(note => note.duration)).toEqual([100]);
    expect(events(SCHEDULED_LIVE_MIDI_EVENT).filter(detail => detail.phase === "cancel").map(detail => detail.noteId).sort())
      .toEqual(["disposed_future", "disposed_voice"]);
    expect(worklet.unsubscribe).toHaveBeenCalledOnce();
    expect(worklet.unsubscribe.mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(window.dispatchEvent).mock.invocationCallOrder.at(-1)!);
  });

  it("instrument selection releases held worklet owners while retaining their final event metadata", async () => {
    const music = useMusicStore(); const patterns = recorder();
    const owner = await music.attackExactPitch("C4");
    worklet.listener!.onEvent(event(owner!, "live_selection", "attack", 12));
    useInstrumentStore().selectionEpoch++;
    expect(worklet.engine.release).toHaveBeenCalledWith(owner, true); // A stop: an unstarted note is dropped.
    worklet.listener!.onEvent(event(owner!, "live_selection", "release", 12.1));
    worklet.listener!.onOwnerEnded(owner!);
    expect(patterns.takeNotes.map(note => note.duration)).toEqual([100]);
    expect(music.activeNotes.size).toBe(0);
  });
});
