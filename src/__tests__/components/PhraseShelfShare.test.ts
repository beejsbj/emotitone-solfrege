import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { setActivePinia } from "pinia";
import { createTestPinia } from "../helpers/test-utils";
import { dismissSharedPhraseNotice, sharedPhraseNotice } from "@/composables/useSharedPhraseLink";
import SharedPhraseNotice from "@/components/ui/SharedPhraseNotice.vue";
import PhraseShelf from "@/components/patterns/PhraseShelf.vue";
import * as phraseShare from "@/services/phraseShare";
import { reportSaveFailure, reportSaveSuccess, saveFailureNotice } from "@/services/safeStorage";
import { libraryPhrases, usePhrasesStore } from "@/stores/phrases";

vi.mock("@/services/superdoughAudio", () => ({
  setStrudelLaBasedMinor: vi.fn(),
  setLiveSynthControls: vi.fn(),
  attackNote: vi.fn().mockResolvedValue(undefined),
  releaseNote: vi.fn(),
  stopNote: vi.fn(),
  releaseAll: vi.fn(),
  playNoteWithDuration: vi.fn().mockResolvedValue(undefined),
  initSuperdoughAudio: vi.fn().mockResolvedValue(undefined),
  isPrewarmed: vi.fn().mockReturnValue(true),
  prewarmSoundSamples: vi.fn().mockResolvedValue(undefined),
  getAudioContext: vi.fn(() => ({ state: "running", currentTime: 0 })),
  playStrudelCode: vi.fn().mockResolvedValue(undefined),
  stopStrudelPlayback: vi.fn(),
}));

// Use the real Library and desk paths with synthetic input, independent of catalogue order.
vi.mock("@/data/patterns", () => ({
  retiredDefaultPatternIds: new Set(),
  defaultPatterns: [{
    id: "share-test", name: "Test phrase", createdAt: 1,
    key: "D", mode: "dorian", instrument: "sine", bpm: 96, duration: 1000,
    notes: [
      { id: "first", note: "D4", octave: 4, scaleDegree: 1, scaleIndex: 0, pressTime: 0, releaseTime: 100, duration: 100 },
      { id: "second", note: "D5", octave: 5, scaleDegree: 1, scaleIndex: 0, pressTime: 300, releaseTime: 600, duration: 300 },
    ],
  }],
}));

const library = libraryPhrases[0];

function inputDevice(device: "phone" | "desktop" | "hybrid") {
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media,
    matches: media.includes("any-pointer: fine") ? device !== "phone"
      : media.includes("pointer: coarse") && device !== "desktop",
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
}

function shareButton(wrapper: ReturnType<typeof mount>, name: string) {
  const button = wrapper.findAll('[data-action="share"]')
    .find((candidate) => candidate.attributes("aria-label")?.includes(name));
  if (!button) throw new Error(`No share button for ${name}`);
  return button;
}

async function linkedPhrase(url: string) {
  return phraseShare.decodePhraseShare(phraseShare.phraseShareToken(new URL(url).hash)!);
}

async function warmedShelf() {
  // Compression can span several tasks. Wait for the actual link builders,
  // so the click below tests the warm path even on a busy machine.
  const preparing = vi.spyOn(phraseShare, "phraseShareUrl");
  try {
    const wrapper = mount(PhraseShelf);
    await Promise.all(preparing.mock.results.map(({ value }) => value));
    await flushPromises();
    return wrapper;
  } finally {
    preparing.mockRestore();
  }
}

describe("sharing a phrase from the reel", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createTestPinia());
    inputDevice("phone");
    // On the desk, only looked at: the strip is a copy that carries its source's name.
    usePhrasesStore().openPhrase(library.id);
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
  });

  afterEach(() => {
    dismissSharedPhraseNotice();
    reportSaveSuccess("share-test");
    usePhrasesStore().removeEventListeners();
    vi.unstubAllGlobals();
  });

  it("explains a phrase too large for a link and copies nothing", async () => {
    const phrases = usePhrasesStore();
    const id = phrases.receiveSharedPhrase({ ...library, name: "Long take",
      notes: Array.from({ length: 1025 }, (_, index) => ({ ...library.notes[0], id: `long-${index}` })) });
    expect(id).not.toBeNull();
    sharedPhraseNotice.value = null;
    const wrapper = mount(PhraseShelf);
    await shareButton(wrapper, "Long take").trigger("click");
    await vi.waitFor(() => expect(sharedPhraseNotice.value).toContain("could not be shared"));
    expect(writeText).not.toHaveBeenCalled();
    expect(phrases.take.notes).toHaveLength(1025);
    wrapper.unmount();
  });

  it.each(["library", "desk"])("shares a renamed library phrase from the %s with its displayed name", async (surface) => {
    const phrases = usePhrasesStore();
    phrases.renamePhrase(library.id, "My library melody");
    if (surface === "library") phrases.startBlankTake();
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const wrapper = mount(PhraseShelf);
    if (surface === "library") wrapper.getComponent({ name: "PatternReel" }).vm.$emit("share", library.id);
    else await shareButton(wrapper, "My library melody").trigger("click");
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const delivery = share.mock.calls[0][0];
    expect(delivery.title).toBe("My library melody");
    expect((await linkedPhrase(delivery.url))?.name).toBe("My library melody");
    expect(wrapper.find('[data-action="copy"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("copies a link that opens the same phrase, in its own key and sound", async () => {
    const wrapper = mount(PhraseShelf);
    await shareButton(wrapper, library.name!).trigger("click");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await flushPromises();

    const url = writeText.mock.calls[0][0] as string;
    expect(url.startsWith(`${window.location.origin}/#phrase=`)).toBe(true);
    const received = await linkedPhrase(url);
    expect(received?.name).toBe(library.name);
    expect(received?.duration).toBe(library.duration);
    expect(received?.context).toMatchObject({
      instrument: library.context.instrument,
      key: library.context.key,
      mode: library.context.mode,
      bpm: library.context.bpm,
      shape: library.context.shape,
    });
    expect(received?.notes.map((note) => note.note)).toEqual(library.notes.map((note) => note.note));
    // The button says the link is on the clipboard.
    expect(shareButton(wrapper, library.name!).attributes("aria-label")).toBe(`Copied a link to ${library.name}`);
    wrapper.unmount();
  });

  it.each(["desktop", "hybrid"] as const)("offers Copy link on a %s even with Web Share", async (device) => {
    inputDevice(device);
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const wrapper = await warmedShelf();
    const notice = mount(SharedPhraseNotice);
    const button = shareButton(wrapper, library.name!);
    expect(button.attributes("aria-label")).toBe(`Copy link to ${library.name}`);
    // A warmed link reaches the clipboard in the initiating click.
    (button.element as HTMLButtonElement).click();
    expect(writeText).toHaveBeenCalledTimes(1);
    await flushPromises();
    const url = writeText.mock.calls[0][0];
    expect((await linkedPhrase(url))?.name).toBe(library.name);
    expect(notice.get('[role="status"]').text()).toContain("Link copied");
    expect(notice.get("input").element.value).toBe(url);
    expect(notice.get('button[aria-label="Copy link"]').text()).toBe("Copy link");
    await notice.get('button[aria-label="Copy link"]').trigger("click");
    expect(writeText).toHaveBeenNthCalledWith(2, url);
    expect(share).not.toHaveBeenCalled();
    await notice.get('button[aria-label="Dismiss link"]').trigger("click");
    expect(notice.find("input").exists()).toBe(false);
    notice.unmount();
    wrapper.unmount();
  });

  it("does not let an older uncached click overwrite a newer copy", async () => {
    inputDevice("desktop");
    // The uncompressed builder resolves on the microtask queue.
    vi.stubGlobal("CompressionStream", undefined);
    const wrapper = await warmedShelf();
    const button = shareButton(wrapper, library.name!).element as HTMLButtonElement;
    usePhrasesStore().renamePhrase(library.id, "Temporary title");
    button.click();
    usePhrasesStore().renamePhrase(library.id, library.name!);
    button.click();
    expect(writeText).toHaveBeenCalledTimes(1);
    await flushPromises();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect((await linkedPhrase(writeText.mock.calls[0][0]))?.name).toBe(library.name);
    wrapper.unmount();
  });

  it("leaves a denied, uncached link selectable and retries it on a fresh click", async () => {
    inputDevice("desktop");
    const share = vi.fn();
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    writeText.mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));
    const wrapper = await warmedShelf();
    const notice = mount(SharedPhraseNotice);
    // Renaming between precomputation and the click invalidates the cached URL.
    usePhrasesStore().renamePhrase(library.id, "Fresh title");
    (shareButton(wrapper, library.name!).element as HTMLButtonElement).click();
    await vi.waitFor(() => expect(notice.text()).toContain("Clipboard unavailable"));
    const field = notice.get("input");
    expect(field.element.readOnly).toBe(true);
    expect((await linkedPhrase(field.element.value))?.name).toBe("Fresh title");
    expect(writeText).toHaveBeenCalledWith(field.element.value);
    expect(share).not.toHaveBeenCalled();
    expect(shareButton(wrapper, "Fresh title").attributes("aria-label")).not.toContain("Copied");
    await field.trigger("click");
    expect(field.element.selectionEnd).toBe(field.element.value.length);
    (notice.get('button[aria-label="Copy link"]').element as HTMLButtonElement).click();
    expect(writeText).toHaveBeenNthCalledWith(2, field.element.value);
    await flushPromises();
    expect(notice.get('[role="status"]').text()).toContain("Link copied");
    notice.unmount();
    wrapper.unmount();
  });

  it("hands the link to the phone's share sheet where there is one", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const wrapper = mount(PhraseShelf);
    await shareButton(wrapper, library.name!).trigger("click");
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    await flushPromises();

    expect(share.mock.calls[0][0].title).toBe(library.name);
    expect((await linkedPhrase(share.mock.calls[0][0].url))?.name).toBe(library.name);
    expect(writeText).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("opens the share sheet inside the tap itself, so Safari still counts it as a tap", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const wrapper = await warmedShelf();

    (shareButton(wrapper, library.name!).element as HTMLButtonElement).click();
    // No await between the tap and the share sheet.
    expect(share).toHaveBeenCalledTimes(1);
    expect((await linkedPhrase(share.mock.calls[0][0].url))?.name).toBe(library.name);
    wrapper.unmount();
  });

  it("shows the link when neither the share sheet nor the clipboard will take it", async () => {
    Object.defineProperty(navigator, "share", {
      value: vi.fn().mockRejectedValue(new DOMException("no tap", "NotAllowedError")),
      configurable: true,
    });
    writeText.mockRejectedValue(new DOMException("no tap", "NotAllowedError"));
    const wrapper = mount(PhraseShelf);
    const notice = mount(SharedPhraseNotice);
    await shareButton(wrapper, library.name!).trigger("click");
    await vi.waitFor(() => expect(notice.text()).toContain("Clipboard unavailable"));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect((await linkedPhrase(notice.get("input").element.value))?.name).toBe(library.name);
    notice.unmount();
    wrapper.unmount();
  });

  it.each(["blocked", "pending"])("retires a %s link as soon as a different phone share starts", async (state) => {
    const denied = new DOMException("blocked", "NotAllowedError");
    const share = vi.fn().mockRejectedValueOnce(denied).mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    let finishWrite!: () => void;
    if (state === "blocked") writeText.mockRejectedValueOnce(denied);
    else writeText.mockReturnValueOnce(new Promise<void>((resolve) => { finishWrite = resolve; }));

    const wrapper = await warmedShelf();
    const notice = mount(SharedPhraseNotice);
    await shareButton(wrapper, library.name!).trigger("click");
    await flushPromises();
    expect((await linkedPhrase(notice.get("input").element.value))?.name).toBe(library.name);
    expect(notice.text()).toContain(state === "blocked" ? "Clipboard unavailable" : "Copying link");

    // Open a different take and share before the shelf has prepared its URL.
    reportSaveFailure("quota", "share-test");
    const next = usePhrasesStore().receiveSharedPhrase({ ...library, name: "Second phrase" });
    wrapper.getComponent({ name: "PatternReel" }).vm.$emit("share", next);
    expect(share).toHaveBeenCalledTimes(1);
    expect(sharedPhraseNotice.value).toBeNull();
    expect(saveFailureNotice.value?.kind).toBe("quota");
    reportSaveSuccess("share-test");

    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    expect((await linkedPhrase(share.mock.calls[1][0].url))?.name).toBe("Second phrase");
    if (state === "pending") finishWrite();
    await flushPromises();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(notice.find('[role="status"]').exists()).toBe(false);
    expect(notice.find("input").exists()).toBe(false);
    notice.unmount();
    wrapper.unmount();
  });

  it("sends nothing when the player closes the share sheet", async () => {
    const share = vi.fn().mockRejectedValue(new DOMException("closed", "AbortError"));
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const wrapper = mount(PhraseShelf);
    await shareButton(wrapper, library.name!).trigger("click");
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    await flushPromises();
    expect(writeText).not.toHaveBeenCalled();
    expect(sharedPhraseNotice.value).toContain("cancelled");
    wrapper.unmount();
  });
});
