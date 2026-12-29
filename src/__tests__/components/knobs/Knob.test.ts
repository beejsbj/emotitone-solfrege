import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, nextTick, ref } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Knob from "@/components/primatives/Knob/index.vue";
import knobSource from "@/components/primatives/Knob/index.vue?raw";
import { formatKnobDisplayValue } from "@/components/primatives/Knob/displayValue";
import optionsKnobSource from "@/components/primatives/Knob/OptionsKnob.vue?raw";
import knobFaceSource from "@/components/primatives/Knob/KnobFace.vue?raw";
import booleanKnobSource from "@/components/primatives/Knob/BooleanKnob.vue?raw";
import motionGuideSource from "@/style-guide/tokens/TokenMotion.vue?raw";
import { MODE_OPTIONS } from "@/data/musicData";
import { PLAY_MODE_OPTIONS } from "@/data/playStyles";
import { uiBeatClock } from "@/composables/useUIBeat";

const instrumentControlSource = readFileSync(
  resolve(process.cwd(), "src/components/primatives/instrumentControl.css"),
  "utf8",
);

const { triggerUIHaptic } = vi.hoisted(() => ({
  triggerUIHaptic: vi.fn(),
}));

vi.mock("@/composables/useGSAP", () => ({
  default: () => ({}),
}));

vi.mock("@/utils/hapticFeedback", () => ({
  triggerUIHaptic,
}));

describe("Knob public interface", () => {
  let wrappers: VueWrapper[] = [];

  const render = (props: Record<string, unknown> = {}, attachTo?: HTMLElement) => {
    const wrapper = mount(Knob, { props, attachTo });
    wrappers.push(wrapper);
    return wrapper;
  };

  beforeEach(() => {
    triggerUIHaptic.mockClear();
  });

  afterEach(() => {
    for (const wrapper of wrappers) wrapper.unmount();
    wrappers = [];
    document.body.innerHTML = "";
    uiBeatClock.stop();
    vi.restoreAllMocks();
  });

  const documentEvent = async (type: string, event: Event) => {
    expect(event.type).toBe(type);
    document.dispatchEvent(event);
    await nextTick();
  };

  const touchEvent = (
    type: string,
    touches: Array<{ identifier: number; clientX: number; clientY: number }>,
    changedTouches = touches,
  ) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, {
      touches: { value: touches },
      changedTouches: { value: changedTouches },
    });
    return event;
  };

  it("shows formatted values above contact, updates immediately, and removes on release", async () => {
    expect(knobSource).toContain('import Readout from "../Readout.vue"');
    const wrapper = render({ modelValue: -4.84, type: "range", formatValue: (v: number) => `${v} dB` });
    expect(document.querySelector(".knob-readout")).toBeNull();
    await wrapper.trigger("mousedown", { clientX: 150, clientY: 300 });
    const follower = document.querySelector(".knob-readout")!;
    expect(follower.textContent).toContain("-4.84 dB");
    expect((follower as HTMLElement).style.transform).toContain("translate3d(150px, 244px, 0)");
    expect(follower.querySelector(".readout__window--ivory")).not.toBeNull();
    expect(follower.querySelector(".readout__lit")?.textContent).toBe("-4.84 dB");
    expect(follower.querySelector(".readout__ghost")?.textContent).toBe(" 8 88 88");
    const paper = follower.querySelector(".readout__window")!;
    expect(paper.classList).toContain("readout__window--bounce-b");
    await wrapper.setProps({ modelValue: -3.2 });
    expect(follower.textContent).toContain("-3.2 dB");
    expect(paper.classList).toContain("readout__window--bounce-a");
    await wrapper.setProps({ modelValue: -3.2 });
    expect(paper.classList).toContain("readout__window--bounce-a");
    await documentEvent("mouseup", new MouseEvent("mouseup"));
    expect(document.querySelector(".knob-readout")).toBeNull();
  });

  it.each([
    [3, 1, "", "3.0"],
    [2, 1, "k", "2.0"],
    [1, 2, "s", "1.00"],
    [1.2, 2, "s", "1.20"],
    [4, 3, "s", "4.00"],
  ] as const)('shows %s formatted to %i places with unit "%s" on the face and follower', async (value, places, unit, expected) => {
    const wrapper = render({
      modelValue: value,
      type: "range",
      formatValue: (v: number) => v.toFixed(places) + unit,
    });
    expect(wrapper.get(".knob-range-value__number").text()).toBe(expected);
    if (unit) expect(wrapper.get(".knob-range-value__unit").text()).toBe(unit);
    await wrapper.trigger("mousedown", { clientX: 150, clientY: 300 });
    expect(document.querySelector(".knob-readout .readout__lit")?.textContent).toBe(expected + unit);
    await documentEvent("mouseup", new MouseEvent("mouseup"));
  });

  it("caps displayed numeric precision at two places without changing formatter semantics", async () => {
    expect(formatKnobDisplayValue("0.30000000000000004s")).toBe("0.3s");
    expect(formatKnobDisplayValue(1.236)).toBe("1.24");
    expect(formatKnobDisplayValue("±1.234°")).toBe("±1.23°");
    expect(formatKnobDisplayValue("+1.234dB")).toBe("+1.23dB");
    expect(formatKnobDisplayValue("1.234e-7")).toBe("1.234e-7");
    expect(formatKnobDisplayValue("Auto 1.234")).toBe("Auto 1.234");

    const wrapper = render({
      modelValue: 0.30000000000000004,
      type: "range",
      formatValue: (v: number) => `${v}s`,
    });

    expect(wrapper.get(".knob-range-value__number").text()).toBe("0.3");
    expect(wrapper.get(".knob-range-value__unit").text()).toBe("s");

    await wrapper.trigger("mousedown", { clientX: 150, clientY: 300 });
    expect(document.querySelector(".knob-readout")?.textContent).toContain("0.3s");

    await wrapper.setProps({ modelValue: 1.236 });
    expect(wrapper.get(".knob-range-value__number").text()).toBe("1.24");
    expect(document.querySelector(".knob-readout")?.textContent).toContain("1.24s");
    await documentEvent("mouseup", new MouseEvent("mouseup"));
  });

  it("uses the Brass bezel for a brass Knob readout", async () => {
    const wrapper = render({ modelValue: 64, type: "range", tone: "brass" });
    await wrapper.trigger("mousedown", { clientX: 150, clientY: 300 });
    const follower = document.querySelector(".knob-readout")!;
    expect(follower.querySelector(".readout__window--brass")).not.toBeNull();
    expect(follower.querySelector(".readout__window--ivory")).toBeNull();
    await documentEvent("mouseup", new MouseEvent("mouseup"));
  });

  it("scales a complete wrapped value when the visual viewport is too short", async () => {
    const viewportDescriptor = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: { width: 80, height: 64, offsetLeft: 0, offsetTop: 0 },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get() {
        return this.classList.contains("knob-readout")
          ? 48
          : widthDescriptor?.get?.call(this) ?? 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return this.classList.contains("knob-readout")
          ? 160
          : heightDescriptor?.get?.call(this) ?? 0;
      },
    });

    try {
      const wrapper = render({
        modelValue: "major pentatonic",
        options: [{ label: "Major Pentatonic", value: "major pentatonic" }],
      });
      await wrapper.trigger("mousedown", { clientX: 40, clientY: 32 });
      const follower = document.querySelector<HTMLElement>(".knob-readout")!;
      expect(follower.textContent).toContain("Major Pentatonic");
      expect(follower.style.maxInlineSize).toBe("48px");
      expect(follower.style.transform).toContain("scale(0.2)");
      await documentEvent("mouseup", new MouseEvent("mouseup"));
    } finally {
      if (viewportDescriptor) {
        Object.defineProperty(window, "visualViewport", viewportDescriptor);
      } else {
        Reflect.deleteProperty(window, "visualViewport");
      }
      if (widthDescriptor) Object.defineProperty(HTMLElement.prototype, "offsetWidth", widthDescriptor);
      if (heightDescriptor) Object.defineProperty(HTMLElement.prototype, "offsetHeight", heightDescriptor);
    }
  });

  it("shows full option labels and dismisses for a horizontal gesture", async () => {
    const wrapper = render({ modelValue: "minor", options: [{ label: "Harmonic minor", value: "minor" }] });
    await wrapper.trigger("mousedown", { clientX: 150, clientY: 300 });
    expect(document.querySelector(".knob-readout")?.textContent).toContain("Harmonic minor");
    await documentEvent("mousemove", new MouseEvent("mousemove", { clientX: 190, clientY: 302 }));
    expect(document.querySelector(".knob-readout")).toBeNull();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });

  it("cancels touch without tapping and cleans up a held follower on unmount", async () => {
    const wrapper = render({ modelValue: "a", options: ["a", "b"] });
    const contact = { identifier: 4, clientX: 150, clientY: 300 };
    wrapper.element.dispatchEvent(touchEvent("touchstart", [contact]));
    await nextTick();
    expect(document.querySelector(".knob-readout")).not.toBeNull();
    await documentEvent("touchcancel", touchEvent("touchcancel", [], [contact]));
    expect(document.querySelector(".knob-readout")).toBeNull();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await wrapper.trigger("mousedown", { clientX: 150, clientY: 300 });
    vi.spyOn(document, "removeEventListener");
    wrapper.unmount();
    wrappers = wrappers.filter((entry) => entry !== wrapper);
    expect(document.querySelector(".knob-readout")).toBeNull();
    expect(document.removeEventListener).toHaveBeenCalledWith("mousemove", expect.any(Function));
  });

  it("keeps a multi-touch drag bound to its initiating finger", async () => {
    const wrapper = render({ modelValue: "a", options: ["a", "b"] });
    const heldKey = { identifier: 3, clientX: 30, clientY: 700 };
    const knobFinger = { identifier: 8, clientX: 150, clientY: 300 };
    wrapper.element.dispatchEvent(touchEvent(
      "touchstart",
      [heldKey, knobFinger],
      [knobFinger],
    ));
    await nextTick();

    const secondKnobFinger = { identifier: 12, clientX: 160, clientY: 310 };
    wrapper.element.dispatchEvent(touchEvent(
      "touchstart",
      [heldKey, knobFinger, secondKnobFinger],
      [secondKnobFinger],
    ));
    await nextTick();

    await documentEvent("touchmove", touchEvent("touchmove", [
      { ...heldKey, clientY: 620 },
      knobFinger,
      { ...secondKnobFinger, clientY: 230 },
    ]));
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();

    await documentEvent("touchend", touchEvent(
      "touchend",
      [knobFinger],
      [heldKey, secondKnobFinger],
    ));
    expect(document.querySelector(".knob-readout")).not.toBeNull();

    const movedKnobFinger = { ...knobFinger, clientY: 250 };
    await documentEvent("touchmove", touchEvent("touchmove", [movedKnobFinger]));
    expect(wrapper.emitted("update:modelValue")).toEqual([["b"]]);

    await documentEvent("touchend", touchEvent("touchend", [], [movedKnobFinger]));
    expect(document.querySelector(".knob-readout")).toBeNull();
  });

  it("removes a follower when made inert and keeps display-only activation inert", async () => {
    const wrapper = render({ modelValue: "a", options: ["a", "b"] });
    await wrapper.trigger("mousedown", { clientX: 150, clientY: 300 });
    await wrapper.setProps({ isDisplay: true });
    expect(document.querySelector(".knob-readout")).toBeNull();
    await wrapper.trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });

  it("keeps one responsive production anatomy with a bottom label", () => {
    const wrapper = render({ modelValue: 42, label: "Volume" });

    expect(wrapper.classes()).toContain("knob-wrapper");
    expect(wrapper.classes()).toContain("instrument-control");
    expect(wrapper.classes()).not.toContain("max-w-12");
    expect(wrapper.find(".knob-wrapper__face").exists()).toBe(true);
    expect(wrapper.get(".knob-wrapper__face").classes()).toContain("instrument-control__face");
    expect(wrapper.get(".knob-wrapper__label").element.tagName).toBe("SPAN");
    expect(wrapper.get(".knob-wrapper__label").classes()).toContain("instrument-control__label");
    expect(wrapper.get(".knob-wrapper__label").text()).toBe("Volume");
    expect(wrapper.find(".knob-face").exists()).toBe(true);
    expect(wrapper.find(".knob-primitive__label").exists()).toBe(false);
    expect(instrumentControlSource).toMatch(
      /\.instrument-control__face\s*\{[^}]*min-inline-size: 0;/s,
    );
  });

  it("bounces only after an external context-change signal and stays still for Reduced Motion", async () => {
    const wrapper = render({ modelValue: 120, changeSignal: 0 });

    expect(wrapper.classes()).not.toContain("knob-wrapper--context-bounce-a");
    await wrapper.setProps({ modelValue: 96, changeSignal: 1 });
    expect(wrapper.classes()).toContain("knob-wrapper--context-bounce-a");
    await wrapper.setProps({ modelValue: 84, changeSignal: 2 });
    expect(wrapper.classes()).toContain("knob-wrapper--context-bounce-b");
    expect(knobSource).toContain(
      "animation: knob-context-bounce-a var(--dur-bounce) var(--ease-bounce)",
    );
    expect(knobSource).toMatch(
      /@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*knob-context-bounce-a/,
    );
  });

  it("lets UIBeat scale the actual face while preserving context rebound transforms", async () => {
    const wrapper = render({
      modelValue: 120,
      type: "range",
      changeSignal: 0,
    });
    const generation = uiBeatClock.arm({
      mappingAvailable: true,
      bpm: 120,
      meter: { beatsPerBar: 4, beatUnit: 4 },
    });
    uiBeatClock.publish(generation, { rawPosition: 0.25, barPosition: 0.25 });

    const face = wrapper.get(".knob-wrapper__face");
    expect(face.attributes("data-ui-beat-state")).toBe("running");
    expect(face.attributes("style")).toContain("scale: 0.800");
    expect(wrapper.find(".knob-face__beat-surface").exists()).toBe(false);

    uiBeatClock.publish(generation, { rawPosition: 0.285, barPosition: 0.285 });

    expect(face.attributes("style")).toContain("scale: 1.100");
    expect(face.attributes("style")).not.toContain("transform");

    await wrapper.setProps({ modelValue: 96, changeSignal: 1 });
    expect(wrapper.classes()).toContain("knob-wrapper--context-bounce-a");
    expect(face.attributes("data-ui-beat-state")).toBe("running");

    await wrapper.setProps({ uiBeat: false });
    expect(face.attributes("data-ui-beat-state")).toBeUndefined();
    expect(face.attributes("data-ui-beat-scale")).toBeUndefined();
    expect(face.attributes("style") ?? "").not.toContain("scale");
    await wrapper.setProps({ uiBeat: true, isDisabled: true });
    expect(face.attributes("data-ui-beat-scale")).toBeUndefined();
    expect(knobSource).toContain("useUIBeatScale(beatTargetRef");
    expect(knobFaceSource).not.toContain("uiBeat");
  });

  it("preserves deprecated value fallback and modelValue precedence", () => {
    expect(render({ value: 42 }).text()).toContain("42");
    expect(render({ modelValue: 7, value: 42 }).text()).toContain("7");
  });

  it("infers the accepted range, boolean, and options roles", () => {
    expect(render({ modelValue: 50 }).get(".knob-face").classes()).toContain(
      "knob-face--range",
    );
    expect(render({ modelValue: false }).get(".knob-face").classes()).toContain(
      "knob-face--boolean",
    );
    expect(
      render({ modelValue: 1, min: 0, max: 1, step: 1 })
        .get(".knob-face")
        .classes(),
    ).toContain("knob-face--boolean");
    expect(
      render({ modelValue: "SQ", options: ["SIN", "SQ"] })
        .get(".knob-face")
        .classes(),
    ).toContain("knob-face--options");
  });

  it("exposes Ring and Arc with semantic Brass and Ivory treatments", () => {
    const ring = render({
      modelValue: 64,
      visual: "ring",
      tone: "brass",
    });
    const arc = render({
      modelValue: 64,
      visual: "arc",
      tone: "ivory",
    });

    expect(ring.get(".knob-face").classes()).toEqual(
      expect.arrayContaining(["knob-face--ring", "knob-face--brass"]),
    );
    expect(ring.find(".knob-face__dome").exists()).toBe(true);
    expect(arc.get(".knob-face").classes()).toEqual(
      expect.arrayContaining(["knob-face--arc", "knob-face--ivory"]),
    );
    expect(arc.find(".knob-face__dome").exists()).toBe(false);
    expect(ring.find(".knob-face__beat-surface").exists()).toBe(false);
    expect(arc.find(".knob-face__beat-surface").exists()).toBe(false);
    expect(ring.get(".knob-wrapper__face").attributes("data-ui-beat-scale")).toBe("");
    expect(arc.get(".knob-wrapper__face").attributes("data-ui-beat-scale")).toBe("");
    expect(knobSource).toContain("useUIBeatScale(beatTargetRef");
    expect(knobFaceSource).not.toContain("uiBeatClock");
    expect(knobFaceSource).not.toContain("setInterval");
    expect(knobFaceSource).not.toContain("requestAnimationFrame");

    const brassBoolean = render({ modelValue: true, type: "boolean", tone: "brass" });
    expect(brassBoolean.get(".knob-boolean__ball").classes()).toContain("brass");
    expect(knobFaceSource).toContain("var(--brass-hi)");
    expect(booleanKnobSource).toContain("var(--shadow-glow-brass)");
  });

  it("lights the Analog Ring LED collar by role while Digital Arc keeps its stroke", async () => {
    const litCount = (wrapper: VueWrapper) =>
      wrapper.findAll(".knob-face__chad--lit").length;

    const range = render({ modelValue: 64, type: "range", visual: "ring" });
    expect(range.findAll(".knob-face__chad")).toHaveLength(15);
    expect(range.find(".knob-face__collar").exists()).toBe(true);
    expect(range.find(".knob-face__meter").exists()).toBe(false);
    expect(range.findAll(".knob-face circle")).toHaveLength(0);
    expect(litCount(range)).toBe(10);
    await range.setProps({ modelValue: 0 });
    expect(litCount(range)).toBe(0);
    await range.setProps({ modelValue: 100 });
    expect(litCount(range)).toBe(15);

    const booleanOn = render({ modelValue: true, type: "boolean", visual: "ring" });
    expect(litCount(booleanOn)).toBe(15);
    expect(booleanOn.find(".knob-boolean__ball").exists()).toBe(true);
    const booleanOff = render({ modelValue: false, type: "boolean", visual: "ring" });
    expect(litCount(booleanOff)).toBe(0);

    const threeOptions = render({
      modelValue: "TRI",
      type: "options",
      visual: "ring",
      options: ["SIN", "TRI", "SAW"],
    });
    const lit = threeOptions
      .findAll(".knob-face__chad")
      .map((chad) => chad.classes().includes("knob-face__chad--lit"));
    expect(lit.slice(0, 5).some(Boolean)).toBe(false);
    expect(lit.slice(5, 10).every(Boolean)).toBe(true);
    expect(lit.slice(10).some(Boolean)).toBe(false);

    for (const [index, option] of PLAY_MODE_OPTIONS.entries()) {
      const playMode = render({
        modelValue: option.value,
        type: "options",
        visual: "ring",
        options: PLAY_MODE_OPTIONS,
      });
      expect(litCount(playMode), `Style option ${index}`).toBeGreaterThan(0);
    }

    const arc = render({ modelValue: 64, type: "range", visual: "arc" });
    expect(arc.find(".knob-face__chad").exists()).toBe(false);
    expect(arc.find(".knob-face__meter").exists()).toBe(true);
    expect(arc.findAll(".knob-face circle")).toHaveLength(2);

    expect(knobFaceSource).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.knob-face__chad[^}]*transition: none;/,
    );
  });

  it("drives lit collar chads from explicit and per-option colours", () => {
    const explicit = render({
      modelValue: 64,
      visual: "ring",
      tone: "brass",
      themeColor: "hotpink",
    });
    expect(explicit.get(".knob-face").attributes("style")).toContain("hotpink");
    expect(knobFaceSource).toMatch(/\.knob-face__chad--lit \{[^}]*fill: currentColor;/);

    const option = render({
      modelValue: "SQ",
      visual: "ring",
      options: [
        { label: "Sine", value: "SIN" },
        { label: "Square", value: "SQ", color: "#67bdd2" },
      ],
    });
    expect(option.get(".knob-face").attributes("style")).toContain("#67bdd2");
    expect(option.findAll(".knob-face__chad--lit").length).toBeGreaterThan(0);
  });

  it("renders production role grammar through the public interface", () => {
    const range = render({
      modelValue: 3.456,
      type: "range",
      formatValue: (value: number) => `${value}s`,
    });
    expect(range.text()).toContain("3.46");
    expect(range.text()).toContain("s");

    const boolean = render({ modelValue: true, type: "boolean", visual: "arc" });
    expect(boolean.get(".knob-face").classes()).toContain("knob-face--active");
    expect(boolean.find(".knob-boolean__ball").exists()).toBe(true);
    expect(boolean.findAll(".knob-face circle")).toHaveLength(2);

    const options = render({
      modelValue: "SQ",
      type: "options",
      visual: "arc",
      options: [
        { label: "Sine", value: "SIN" },
        { label: "Square", value: "SQ", color: "tomato" },
        { label: "Saw", value: "SAW" },
      ],
    });
    expect(options.text()).toContain("Square");
    expect(options.findAll(".knob-face circle")).toHaveLength(3);
    expect(options.get(".knob-face").attributes("style")).toContain("tomato");

  });

  it("keeps option labels whole and gives long mode names a compact treatment", () => {
    for (const option of MODE_OPTIONS) {
      const options = render({
        modelValue: option.value,
        type: "options",
        options: MODE_OPTIONS,
      });
      const value = options.get(".knob-options__value");

      expect(value.text()).toBe(option.label);
      if (option.label.replace(/\s/g, "").length > 7) {
        expect(value.classes()).toContain("knob-options__value--long");
      }
      if (option.label.includes(" ")) {
        expect(value.classes()).toContain("knob-options__value--multiline");
      }
    }
    expect(optionsKnobSource).toContain("inline-size: 84cqi");
    expect(optionsKnobSource).not.toContain("text-overflow: ellipsis");
    expect(optionsKnobSource).not.toContain("max-inline-size: 58cqi");
  });

  it("uses the shared rip-mode recipe for keyed option-label changes", async () => {
    const options = render({
      modelValue: "major",
      type: "options",
      options: [
        { label: "Major", value: "major" },
        { label: "Phrygian", value: "phrygian" },
      ],
    });

    await options.setProps({ modelValue: "phrygian" });

    expect(options.get(".knob-options__value").text()).toBe("Phrygian");
    expect(optionsKnobSource).toContain('<Transition name="knob-rip-mode">');
    expect(optionsKnobSource).toContain("`${typeof value}:${String(value)}`");
    expect(optionsKnobSource).toContain("animation: rip-mode-in var(--dur-rip-mode) var(--ease-rip-mode) both");
    expect(optionsKnobSource).toContain("animation: rip-mode-out var(--dur-rip-mode) var(--ease-rip-mode) both");
    expect(motionGuideSource).toContain("animation-name: rip-mode-out");
    expect(motionGuideSource).toContain("animation-name: rip-mode-in");
    expect(motionGuideSource).toContain("animation-duration: var(--dur-rip-mode)");
    expect(motionGuideSource).not.toContain("animation: cross-fade-rip");
  });

  it("keeps Boolean Knob keyboard-operable for persistent state consumers", () => {
    const boolean = render({ modelValue: true, type: "boolean", label: "Visuals" });

    expect(boolean.element.tagName).toBe("BUTTON");
    expect(boolean.attributes("type")).toBe("button");
    expect(boolean.attributes("aria-pressed")).toBe("true");
    expect(boolean.attributes("aria-label")).toBe("Visuals");
  });

  it("exposes option Knobs as keyboard-operable indexed controls", async () => {
    const options = render({
      modelValue: "together",
      type: "options",
      options: PLAY_MODE_OPTIONS,
      label: "Style",
    });

    expect(options.attributes("role")).toBe("slider");
    expect(options.attributes("tabindex")).toBe("0");
    expect(options.attributes("aria-label")).toBe("Style");
    expect(options.attributes("aria-valuenow")).toBe("0");
    expect(options.attributes("aria-valuetext")).toBe("Together");

    await options.trigger("keydown", { key: "ArrowLeft" });
    expect(options.emitted("update:modelValue")).toBeUndefined();

    await options.trigger("keydown", { key: "ArrowRight" });
    await options.setProps({ modelValue: "strum-up" });
    expect(options.attributes("aria-valuenow")).toBe("1");
    expect(options.attributes("aria-valuetext")).toBe("Strum ↑");

    await options.trigger("keydown", { key: "End" });
    await options.setProps({ modelValue: PLAY_MODE_OPTIONS.at(-1)!.value });
    expect(options.attributes("aria-valuenow")).toBe(String(PLAY_MODE_OPTIONS.length - 1));
    expect(options.attributes("aria-valuetext")).toBe(PLAY_MODE_OPTIONS.at(-1)!.label);
    const updatesAtEnd = options.emitted("update:modelValue")?.length;
    await options.trigger("keydown", { key: "ArrowRight" });
    expect(options.emitted("update:modelValue")).toHaveLength(updatesAtEnd!);

    await options.trigger("keydown", { key: "Home" });

    expect(options.emitted("update:modelValue")).toEqual([
      ["strum-up"],
      [PLAY_MODE_OPTIONS.at(-1)!.value],
      ["together"],
    ]);
  });

  it("removes disabled option Knobs from keyboard interaction", async () => {
    const options = render({
      modelValue: "together",
      type: "options",
      options: PLAY_MODE_OPTIONS,
      label: "Style",
      isDisabled: true,
    });

    expect(options.attributes("tabindex")).toBe("-1");
    expect(options.attributes("aria-disabled")).toBe("true");
    await options.trigger("keydown", { key: "ArrowRight" });
    expect(options.emitted("update:modelValue")).toBeUndefined();
  });

  it("keeps explicit theme and per-option colors ahead of semantic tone", () => {
    const explicit = render({
      modelValue: 64,
      tone: "brass",
      themeColor: "hotpink",
    });
    expect(explicit.get(".knob-face").attributes("style")).toContain("hotpink");

    const option = render({
      modelValue: "SQ",
      tone: "brass",
      options: [{ label: "Square", value: "SQ", color: "tomato" }],
    });
    expect(option.get(".knob-face").attributes("style")).toContain("tomato");
  });

  it("emits both current and deprecated updates for boolean taps", async () => {
    const wrapper = render({ modelValue: false, type: "boolean" });

    await wrapper.trigger("click");

    expect(wrapper.emitted("update:modelValue")).toEqual([[true]]);
    expect(wrapper.emitted("update:value")).toEqual([[true]]);
    expect(triggerUIHaptic).toHaveBeenCalledTimes(1);
  });

  it("activates a boolean mouse tap once across mouseup and click", async () => {
    const wrapper = render({ modelValue: false, type: "boolean" });

    await wrapper.trigger("mousedown", { clientX: 20, clientY: 20 });
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await nextTick();

    // Mouseup closes the gesture; the native click is the single activation.
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();

    await wrapper.trigger("click");

    expect(wrapper.emitted("update:modelValue")).toEqual([[true]]);
    expect(triggerUIHaptic).toHaveBeenCalledTimes(1);
  });

  it("advances and wraps real string options on tap", async () => {
    const wrapper = render({
      modelValue: "SAW",
      type: "options",
      options: ["SIN", "TRI", "SAW"],
    });

    await wrapper.trigger("click");

    expect(wrapper.emitted("update:modelValue")).toEqual([["SIN"]]);
    expect(wrapper.emitted("update:value")).toEqual([["SIN"]]);
  });

  it("keeps the newest option label visible during rapid cycling", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1000);
      const wrapper = render({
        modelValue: "major",
        type: "options",
        options: [
          { label: "Major", value: "major" },
          { label: "Phrygian", value: "phrygian" },
          { label: "Dorian", value: "dorian" },
        ],
      });

      await wrapper.setProps({ modelValue: "phrygian" });
      const firstChangedLabel = wrapper.get(".knob-options__value").element;

      vi.setSystemTime(1100);
      await wrapper.setProps({ modelValue: "dorian" });

      expect(wrapper.get(".knob-options__value").element).toBe(firstChangedLabel);
      expect(wrapper.get(".knob-options__value").text()).toBe("Dorian");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not turn horizontal action-row movement into a value change", async () => {
    const Host = defineComponent({
      components: { Knob },
      setup: () => ({ value: ref(50) }),
      template: `
        <div class="action-scroll">
          <Knob v-model="value" type="range" />
        </div>
      `,
    });
    const host = mount(Host, { attachTo: document.body });
    wrappers.push(host);
    const scrollHost = host.get(".action-scroll").element as HTMLElement;
    const knob = host.getComponent(Knob);
    let scrollLeft = 40;
    const setScrollLeft = vi.fn((value: number) => {
      scrollLeft = value;
    });
    Object.defineProperty(scrollHost, "scrollLeft", {
      configurable: true,
      get: () => scrollLeft,
      set: setScrollLeft,
    });

    const mouseAt = (type: string, clientX: number, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        clientX: { value: clientX },
        clientY: { value: clientY },
      });
      return event;
    };

    await knob.trigger("mousedown", { clientX: 100, clientY: 100 });
    document.dispatchEvent(mouseAt("mousemove", 130, 102));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

    expect(setScrollLeft).toHaveBeenCalledWith(10);
    expect(scrollLeft).toBe(10);
    expect(knob.emitted("update:modelValue")).toBeUndefined();
    expect(triggerUIHaptic).not.toHaveBeenCalled();
  });

  it("keeps disabled and display modes pointer-inert", async () => {
    const disabled = render({ modelValue: false, type: "boolean", isDisabled: true });
    expect(disabled.classes()).toContain("pointer-events-none");
    await disabled.trigger("click");
    expect(disabled.emitted("update:modelValue")).toBeUndefined();

    const display = render({ modelValue: 4, type: "range", isDisplay: true });
    expect(display.classes()).toContain("pointer-events-none");
    expect(display.get(".knob-face").classes()).toContain("knob-face--display");
  });
});
