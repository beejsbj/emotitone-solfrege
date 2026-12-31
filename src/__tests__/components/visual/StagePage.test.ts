import { flushPromises, mount } from "@vue/test-utils";
import { createCanvas } from "@napi-rs/canvas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import StagePage from "@/style-guide/StagePage.vue";
import { createStageSpecimenAudio } from "@/style-guide/stage/stageSpecimenAudio";

const wakeAudio = vi.fn<() => Promise<void>>();

vi.mock("@/style-guide/stage/StageSpecimenCanvas.vue", () => ({
  default: defineComponent({
    name: "StageSpecimenCanvas",
    props: ["signal", "relationship", "stageEnabled"],
    setup(_, { expose }) {
      expose({ wakeAudio });
      return () => null;
    },
  }),
}));

describe("Stage lettering comparison", () => {
  const fonts = Object.getOwnPropertyDescriptor(document, "fonts");
  const load = vi.fn();

  beforeEach(() => {
    window.history.replaceState({}, "", "/style-guide/stage?lettering=compare");
    Object.defineProperty(document, "fonts", {
      configurable: true, value: { load, check: () => true },
    });
  });

  afterEach(() => {
    window.history.replaceState({}, "", "/");
    if (fonts) Object.defineProperty(document, "fonts", fonts);
    else Reflect.deleteProperty(document, "fonts");
    vi.restoreAllMocks();
  });

  it("paints the reported, current and proposed labels at Stage sizes without starting the live specimen", async () => {
    load.mockResolvedValueOnce([{}]);
    const painted = new Map<HTMLCanvasElement, { stamps: string[]; chord: string }>();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      const ctx = createCanvas(166, 116).getContext("2d");
      const result = { stamps: [] as string[], chord: "" };
      painted.set(this, result);
      const fill = ctx.fillText.bind(ctx);
      vi.spyOn(ctx, "fillText").mockImplementation((text, x, y) => {
        fill(text, x, y);
        if (x || y) return; // Ignore the second impression for the Ink offset.
        expect(ctx.font).toContain("Lets Jazz");
        if (ctx.font.includes("16px")) {
          expect(ctx.getTransform().b).not.toBe(0);
          result.stamps.push(text);
        } else {
          expect(ctx.font).toContain("38px");
          result.chord += text;
        }
      });
      return ctx as unknown as CanvasRenderingContext2D;
    });
    const wrapper = mount(StagePage);
    try {
      expect(wrapper.find("canvas").exists()).toBe(false);
      await flushPromises();
      expect(wrapper.findComponent({ name: "StageSpecimenCanvas" }).exists()).toBe(false);
      const samples = wrapper.findAll("canvas").map(({ element }) => {
        const { stamps, chord } = painted.get(element)!;
        const labels = [...stamps, chord].join(", ");
        expect(element.getAttribute("aria-label")).toBe(labels);
        return labels;
      });
      expect(samples).toEqual([
        "m3, M3, Am", "M3, m3, C", "Am7", "Amaj7",
        "min3, maj3, Amin", "maj3, min3, Cmaj", "Amin7", "Amaj7",
        "3m, Am7", "3M, AM7",
      ]);
    } finally {
      wrapper.unmount();
    }
  });

  it("does not present a fallback face for review when Lets Jazz fails to load", async () => {
    load.mockRejectedValueOnce(new Error("font unavailable"));
    const wrapper = mount(StagePage);
    try {
      await flushPromises();
      expect(wrapper.get('[role="status"]').text()).toContain("Lets Jazz");
      expect(wrapper.find("canvas").exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });
});

describe("Stage real specimen page", () => {
  beforeEach(() => {
    wakeAudio.mockReset();
    wakeAudio.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("drives the real Stage mount through explicit isolated states", async () => {
    const wrapper = mount(StagePage);
    const stage = wrapper.getComponent({ name: "StageSpecimenCanvas" });

    expect(wrapper.text()).toContain("Stage · real isolated specimen");
    expect(wrapper.text()).toContain("production Stage source");
    expect(stage.props()).toMatchObject({
      signal: "silence",
      relationship: "web",
      stageEnabled: true,
    });
    expect(wrapper.text()).toContain("Signal waiting");

    const borrowed = wrapper.findAll("button").find((button) => button.text() === "Borrowed C♯");
    await borrowed?.trigger("click");
    expect(wakeAudio).not.toHaveBeenCalled();
    expect(stage.props("signal")).toBe("silence");

    const start = wrapper.findAll("button").find((button) => button.text() === "Start synthetic signal");
    await start?.trigger("click");
    await flushPromises();
    expect(wakeAudio).toHaveBeenCalledTimes(1);
    expect(stage.props("signal")).toBe("borrowed");
    expect(wrapper.text()).toContain("without exciting a C-major String");
    expect(wrapper.text()).toContain("Synthetic signal ready");

    const merge = wrapper.findAll("button").find((button) => button.text() === "Merge");
    await merge?.trigger("click");
    expect(stage.props("relationship")).toBe("merge");
    expect(wrapper.findAll("button").some((button) => button.text() === "Off")).toBe(false);
  });

  it("keeps the specimen still and offers a retry when audio activation fails", async () => {
    wakeAudio.mockRejectedValueOnce(new Error("activation denied"));
    const wrapper = mount(StagePage);
    const stage = wrapper.getComponent({ name: "StageSpecimenCanvas" });
    const start = wrapper.findAll("button").find((button) => button.text() === "Start synthetic signal");

    await start?.trigger("click");
    await flushPromises();

    expect(stage.props("signal")).toBe("silence");
    expect(wrapper.text()).toContain("Signal unavailable");
    expect(wrapper.text()).toContain("Try synthetic signal again");

    const retry = wrapper.findAll("button").find((button) => button.text() === "Try synthetic signal again");
    await retry?.trigger("click");
    await flushPromises();

    expect(wakeAudio).toHaveBeenCalledTimes(2);
    expect(stage.props("signal")).toBe("phrase");
    expect(wrapper.text()).toContain("Synthetic signal ready");
  });

  it("retries a hung browser unlock through the Stage start button", async () => {
    const context = {
      state: "suspended",
      createOscillator: () => ({ frequency: { value: 0 }, connect() {}, start() {}, stop() {}, disconnect() {} }),
      createGain: () => ({ gain: { value: 0 }, connect() {}, disconnect() {} }),
      resume: vi.fn(async () => { context.state = "running"; }),
      close: vi.fn(async () => { context.state = "closed"; }),
    };
    context.resume.mockImplementationOnce(() => new Promise(() => {}));
    vi.stubGlobal("AudioContext", vi.fn(() => context));
    const audio = createStageSpecimenAudio(() => "phrase");
    wakeAudio.mockImplementation(audio.resume);
    const wrapper = mount(StagePage);
    try {
      const start = wrapper.get(".stage-page__start");
      await start.trigger("click");
      await flushPromises();
      expect(wrapper.getComponent({ name: "StageSpecimenCanvas" }).props("signal")).toBe("silence");
      expect(start.attributes("disabled")).toBeUndefined();
      await start.trigger("click");
      await flushPromises();
      expect(context.resume).toHaveBeenCalledTimes(2);
      expect(wrapper.text()).toContain("Synthetic signal ready");
      expect(wrapper.getComponent({ name: "StageSpecimenCanvas" }).props("signal")).toBe("phrase");
      expect(start.attributes("disabled")).toBeDefined();
    } finally {
      wrapper.unmount();
      audio.features.cleanup();
    }
  });

  it("publishes moving generic occlusion geometry without presenting a deck copy", async () => {
    vi.useFakeTimers();
    const wrapper = mount(StagePage);
    const boundary = wrapper.get("[data-stage-occluder]");
    const part = wrapper.get("[data-stage-occlusion-part]");
    const reveal = wrapper.findAll("button").find((button) => button.text() === "Reveal");

    expect(boundary.attributes("data-stage-occlusion-active")).toBeUndefined();
    expect(wrapper.text()).toContain("production PatternReel is verified separately");

    await reveal?.trigger("click");
    expect(boundary.attributes("data-stage-occlusion-active")).toBe("true");
    expect(part.attributes("style")).toContain("translateY(-76px)");

    vi.advanceTimersByTime(260);
    await wrapper.vm.$nextTick();
    expect(boundary.attributes("data-stage-occlusion-active")).toBeUndefined();
  });
});
