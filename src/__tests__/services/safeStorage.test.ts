import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, defineStore, setActivePinia } from "pinia";
import { mount } from "@vue/test-utils";
import { createApp, nextTick, ref } from "vue";
import SaveFailureNotice from "@/components/ui/SaveFailureNotice.vue";
import {
  createReadThroughStorage,
  createSafeStorage,
  dismissSaveFailure,
  persistedStatePlugin,
  resetSaveFailure,
  reportSaveFailure,
  reportSaveSuccess,
  saveFailureNotice,
} from "@/services/safeStorage";

const FULL = "Can't save — storage full";

function quotaError() {
  return new DOMException("The quota has been exceeded.", "QuotaExceededError");
}

/** Makes the app's real localStorage throw until the returned function restores it. */
function breakStorage(error: unknown) {
  const storage = window.localStorage as unknown as { setItem: ReturnType<typeof vi.fn> };
  const original = storage.setItem.getMockImplementation();
  storage.setItem.mockImplementation(() => {
    throw error;
  });
  return () => storage.setItem.mockImplementation(original!);
}

const useSketchStore = defineStore(
  "safe-storage-sketch",
  () => {
    const takes = ref<string[]>([]);
    return { takes };
  },
  { persist: { key: "safe-storage-sketch" } },
);

function freshPinia() {
  // Same order as main.ts: Pinia only runs plugins once an app has installed it.
  const pinia = createPinia();
  createApp({}).use(pinia);
  pinia.use(persistedStatePlugin);
  setActivePinia(pinia);
  return pinia;
}

describe("persisted writes that fail", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    window.localStorage.clear();
    resetSaveFailure();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([false, true])("keeps reload visible in mixed failures, newer first: %s", (newerFirst) => {
    if (newerFirst) reportSaveFailure("newer", "instrument");
    reportSaveFailure("unknown", "music");
    reportSaveFailure("quota", "phrases");
    if (!newerFirst) reportSaveFailure("newer", "instrument");
    expect(saveFailureNotice.value?.message).toBe("Can't save — reload to update");
    reportSaveSuccess("phrases");
    expect(saveFailureNotice.value?.message).toBe("Can't save — reload to update");
    reportSaveSuccess("instrument");
    expect(saveFailureNotice.value?.message).toBe("Can't save");
    reportSaveSuccess("music");
    expect(saveFailureNotice.value).toBeNull();
  });

  it("shows the storage-full Sticker, keeps the take in memory, and clears once a write succeeds", async () => {
    freshPinia();
    const store = useSketchStore();
    const wrapper = mount(SaveFailureNotice);
    const restore = breakStorage(quotaError());

    store.takes.push("take one");
    await nextTick();
    await nextTick();

    expect(store.takes).toEqual(["take one"]);
    expect(saveFailureNotice.value?.message).toBe(FULL);
    expect(wrapper.text()).toContain(FULL);
    expect(wrapper.find(".sticker").exists()).toBe(true);

    restore();
    store.takes.push("take two");
    await nextTick();
    await nextTick();

    expect(store.takes).toEqual(["take one", "take two"]);
    expect(saveFailureNotice.value).toBeNull();
    expect(wrapper.text()).not.toContain("Can't save");
    expect(JSON.parse(window.localStorage.getItem("safe-storage-sketch")!).takes).toEqual([
      "take one",
      "take two",
    ]);
  });

  it("works for a real app store wired through the same plugin", async () => {
    freshPinia();
    const { useKeyboardDrawerStore } = await import("@/stores/keyboardDrawer");
    const store = useKeyboardDrawerStore();
    const before = store.drawer.isOpen;
    const restore = breakStorage(quotaError());

    store.drawer.isOpen = !before;
    await nextTick();
    await nextTick();

    expect(store.drawer.isOpen).toBe(!before);
    expect(saveFailureNotice.value?.message).toBe(FULL);
    restore();
  });

  it("says a plain 'Can't save' for failures that are not quota errors", async () => {
    freshPinia();
    const store = useSketchStore();
    breakStorage(new Error("SecurityError: storage disabled"));

    store.takes.push("take");
    await nextTick();
    await nextTick();

    expect(store.takes).toEqual(["take"]);
    expect(saveFailureNotice.value?.message).toBe("Can't save");
  });

  it("raises one notice per failure burst and does not come back after the player dismisses it", async () => {
    freshPinia();
    const store = useSketchStore();
    const wrapper = mount(SaveFailureNotice);
    breakStorage(quotaError());

    for (const take of ["a", "b", "c"]) {
      store.takes.push(take);
      await nextTick();
      await nextTick();
    }
    expect(wrapper.findAll(".sticker")).toHaveLength(1);

    await wrapper.find("button").trigger("click");
    expect(wrapper.find(".sticker").exists()).toBe(false);

    store.takes.push("d");
    await nextTick();
    await nextTick();
    expect(wrapper.find(".sticker").exists()).toBe(false);
  });

  it("shows the notice again when saving recovers after a dismissal and then fails again", async () => {
    freshPinia();
    const store = useSketchStore();
    const wrapper = mount(SaveFailureNotice);
    const restore = breakStorage(quotaError());
    const settle = async () => {
      await nextTick();
      await nextTick();
    };

    store.takes.push("a");
    await settle();
    await wrapper.find("button").trigger("click");
    expect(wrapper.find(".sticker").exists()).toBe(false);

    restore();
    store.takes.push("b");
    await settle();
    expect(saveFailureNotice.value).toBeNull();

    breakStorage(quotaError());
    store.takes.push("c");
    await settle();

    expect(store.takes).toEqual(["a", "b", "c"]);
    expect(wrapper.find(".sticker").text()).toBe(FULL);
  });

  it("reopens a dismissed autosave notice only when the failure changes", () => {
    reportSaveFailure("quota", "instrument");
    dismissSaveFailure();
    reportSaveFailure("quota", "instrument");
    expect(saveFailureNotice.value).toBeNull();
    reportSaveFailure("newer", "instrument");
    expect(saveFailureNotice.value?.message).toBe("Can't save — reload to update");
    dismissSaveFailure();
    reportSaveFailure("newer", "instrument");
    expect(saveFailureNotice.value).toBeNull();
  });

  it("shows the notice again when a different key fails after a dismissal", () => {
    const storage = createSafeStorage(() => ({
      getItem: () => null,
      setItem: () => {
        throw quotaError();
      },
      removeItem: () => {},
    }) as unknown as Storage);

    storage.setItem("emotitone-saved-looks", "x");
    dismissSaveFailure();
    expect(saveFailureNotice.value).toBeNull();

    storage.setItem("emotitone-phrases", "y");
    expect(saveFailureNotice.value?.message).toBe(FULL);
  });

  it("keeps a failed explicit save up until it is dismissed, with no timer to expire it", () => {
    vi.useFakeTimers();
    try {
      const storage = createSafeStorage(() => ({
        getItem: () => null,
        setItem: () => {
          throw quotaError();
        },
        removeItem: () => {},
      }) as unknown as Storage);

      storage.write("emotitone-saved-looks", "x", { oneOff: true });
      vi.advanceTimersByTime(10 * 60 * 1000);
      expect(saveFailureNotice.value?.message).toBe(FULL);

      dismissSaveFailure();
      expect(saveFailureNotice.value).toBeNull();

      // Dismissed, then a different failure is news again.
      storage.setItem("emotitone-phrases", "y");
      expect(saveFailureNotice.value?.message).toBe(FULL);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears a failed explicit save when a retry of the same key succeeds", () => {
    let full = true;
    const backing = new Map<string, string>();
    const storage = createSafeStorage(() => ({
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (full) throw quotaError();
        backing.set(key, value);
      },
      removeItem: () => {},
    }) as unknown as Storage);

    storage.write("emotitone-saved-looks", "x", { oneOff: true });
    expect(saveFailureNotice.value?.message).toBe(FULL);

    full = false;
    expect(storage.write("emotitone-saved-looks", "x", { oneOff: true })).toBe(true);
    expect(saveFailureNotice.value).toBeNull();
  });

  it("names why an attempt failed, and null when it stored", () => {
    let error: unknown = quotaError();
    const storage = createSafeStorage(() => ({
      getItem: () => null,
      setItem: () => {
        if (error) throw error;
      },
      removeItem: () => {},
    }) as unknown as Storage);

    expect(storage.attempt("k", "v")).toBe("quota");
    error = new Error("nope");
    expect(storage.attempt("k", "v")).toBe("unknown");
    error = null;
    expect(storage.attempt("k", "v")).toBeNull();
  });

  it("logs once per burst, not on every failed write", async () => {
    freshPinia();
    const store = useSketchStore();
    breakStorage(quotaError());

    for (const take of ["a", "b", "c"]) {
      store.takes.push(take);
      await nextTick();
      await nextTick();
    }

    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("does not let a small write that still fits end the burst of a key that keeps failing", () => {
    const backing = new Map<string, string>();
    const storage = createSafeStorage(() => ({
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === "big") throw quotaError();
        backing.set(key, value);
      },
      removeItem: (key: string) => void backing.delete(key),
    }) as unknown as Storage);

    storage.setItem("big", "x");
    expect(saveFailureNotice.value?.message).toBe(FULL);

    storage.setItem("small", "y");
    expect(saveFailureNotice.value?.message).toBe(FULL);
    expect(backing.get("small")).toBe("y");
  });

  it("treats an unavailable storage as a failed write instead of throwing", () => {
    const storage = createSafeStorage(() => undefined);

    expect(() => storage.setItem("k", "v")).not.toThrow();
    expect(storage.getItem("k")).toBeNull();
    expect(saveFailureNotice.value?.message).toBe("Can't save");
  });

  it.each(["resolve", "getItem"])("reports a throwing storage read without throwing: %s", (where) => {
    const storage = createSafeStorage(() => {
      if (where === "resolve") throw new Error("Storage access denied");
      return {
        getItem: () => { throw new Error("Storage read denied"); },
      } as unknown as Storage;
    });
    let value: string | null | undefined;
    expect(() => { value = storage.getItem("sketch"); }).not.toThrow();
    expect(value).toBeNull();
    expect(saveFailureNotice.value?.message).toBe("Can't save");
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(() => storage.getItem("sketch")).not.toThrow();
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});

describe("read-through storage (lab pages)", () => {
  it("reads stored bytes, keeps every write in memory, and never changes the backend", () => {
    window.localStorage.setItem("kept", "old");
    window.localStorage.setItem("gone", "x");
    const setItem = vi.mocked(window.localStorage.setItem);
    const removeItem = vi.mocked(window.localStorage.removeItem);
    setItem.mockClear();
    removeItem.mockClear();
    const storage = createReadThroughStorage(() => window.localStorage);
    expect(storage.getItem("kept")).toBe("old");
    storage.setItem("kept", "migrated");
    storage.setItem("fresh", "1");
    storage.removeItem("gone");
    expect(storage.getItem("kept")).toBe("migrated");
    expect(storage.getItem("gone")).toBeNull();
    expect([...Array(storage.length)].map((_, index) => storage.key(index)).sort()).toEqual(["fresh", "kept"]);
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("kept")).toBe("old");
    expect(window.localStorage.getItem("gone")).toBe("x");
  });
});
