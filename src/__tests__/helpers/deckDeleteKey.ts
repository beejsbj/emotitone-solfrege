import { expect } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, disposePinia } from "pinia";
import { nextTick } from "vue";
import type { PersistedPhraseState } from "@/services/phrasePersistence";
import { usePhrasesStore } from "@/stores/phrases";
import { KeyboardPerformanceHost } from "./keyboardPerformanceHost";

function savedIds() {
  const { book } = JSON.parse(localStorage.getItem("phrases")!).data as PersistedPhraseState;
  return book.phrases.find((phrase) => phrase.id === book.takeId)?.notes.map((note) => note.id);
}

async function press(target: Element, key: string, repeat = false) {
  const event = new KeyboardEvent("keydown", { key, code: key, repeat, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  await nextTick();
}

/** A connected control shares the deck's window listener even when the keyboard is hidden. */
export async function expectDeleteToStayOnControl(target: Element, key: string) {
  localStorage.clear();
  const pinia = createPinia();
  const host = mount(KeyboardPerformanceHost, {
    props: { showKeyboard: false },
    global: { plugins: [pinia] },
  });

  try {
    const store = usePhrasesStore(pinia);
    const liveIds = () => store.takeNotes.map((note) => note.id);
    const start = Date.now();
    for (const [index, noteId] of ["first", "second", "third"].entries()) {
      const timestamp = start + index * 300;
      window.dispatchEvent(new CustomEvent("note-played", {
        detail: { noteId, noteName: "C4", solfegeIndex: 0, octave: 4, timestamp },
      }));
      window.dispatchEvent(new CustomEvent("note-released", { detail: { noteId, timestamp: timestamp + 100 } }));
    }
    await nextTick();
    const original = liveIds();
    expect(original).toHaveLength(3);
    expect(savedIds()).toEqual(original);

    (target as HTMLElement).focus();
    expect(document.activeElement).toBe(target);
    await press(target, key);
    expect.soft(liveIds()).toEqual(original);
    expect.soft(savedIds()).toEqual(original);

    // The control goes away while the player is still holding the key.
    (target as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    await press(document.body, key, true);
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    await press(document.body, key, true);
    expect.soft(liveIds()).toEqual(original);
    expect.soft(savedIds()).toEqual(original);

    // Editing must retain native deletion. Its held key can also outlive the field.
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key, code: key, bubbles: true }));
    const field = document.createElement("input");
    document.body.append(field);
    try {
      field.focus();
      const edit = new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true });
      field.dispatchEvent(edit);
      expect(edit.defaultPrevented).toBe(false);
    } finally {
      field.remove();
    }
    await press(document.body, key, true);
    expect.soft(liveIds()).toEqual(original);
    expect.soft(savedIds()).toEqual(original);

    // Even after a lost keyup, a fresh unhandled press and its repeat each undo one.
    await press(document.body, key);
    expect(liveIds()).toEqual(original.slice(0, 2));
    expect(savedIds()).toEqual(original.slice(0, 2));
    await press(document.body, key, true);
    expect(liveIds()).toEqual(original.slice(0, 1));
    expect(savedIds()).toEqual(original.slice(0, 1));
  } finally {
    host.unmount();
    disposePinia(pinia);
    localStorage.clear();
  }
}
