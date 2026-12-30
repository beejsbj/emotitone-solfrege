import { afterEach, describe, expect, it } from "vitest";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import CompoundReelSwitch from "@/style-guide/compounds/CompoundReelSwitch.vue";
import ReelIdentityStudy from "@/style-guide/compounds/ReelIdentityStudy.vue";

enableAutoUnmount(afterEach);

function render() {
  const page = mount(CompoundReelSwitch, { attachTo: document.body });
  const hero = page.get(".reel-switch-specimen");
  const reel = () => hero.get(".pattern-reel");
  const name = () => hero.get(".reel-study__label strong").text();
  const announcement = () => hero.get(".reel-switch__sr-only[aria-live=polite]").text();
  const strip = () => hero.get(".pattern-reel__slot--active .pattern-strip__identity");
  return { hero, reel, name, announcement, strip };
}

describe("Reel identity study", () => {
  it("uses the supplied Loop name even when it differs from its position", async () => {
    const study = mount(ReelIdentityStudy);
    expect(study.find(".reel-study__label").exists()).toBe(false);
    await study.setProps({ reel: { id: "saved", name: "Loop 28", kind: "loop" } });
    expect(study.get("strong").text()).toBe("Loop 28");
    expect(study.get(".reel-study__label").attributes("aria-hidden")).toBe("true");
    expect(study.find("button, [tabindex], [aria-live]").exists()).toBe(false);
  });

  it("keeps the name through pattern changes and the switch’s focus and announcements through turns", async () => {
    const { hero, reel, name, announcement, strip } = render();
    expect(name()).toBe("Home");
    expect(strip().text()).toContain("New take");
    (reel().element as HTMLElement).focus();
    await reel().trigger("keydown", { key: "ArrowRight" });
    expect(document.activeElement).toBe(reel().element);
    expect(name()).toBe("Loop 1");
    expect(strip().text()).toContain("Now");
    expect(announcement()).toBe("Loop 1, reel 2 of 3");
    expect(hero.get("output").text()).toBe("");

    await reel().trigger("keydown", { key: "ArrowUp" });
    expect(strip().text()).toContain("Take 2");
    expect(name()).toBe("Loop 1");
    await reel().trigger("keydown", { key: "ArrowRight" });
    expect(strip().text()).toContain("New take");
    expect(name()).toBe("Loop 2");
    expect(announcement()).toBe("Loop 2, reel 3 of 3");
    expect(hero.get(".reel-switch__pip--sounding").attributes("data-reel-pip")).toBe("loop-1");

    await hero.get('button[aria-label="Previous reel: Loop 1"]').trigger("click");
    expect(strip().text()).toContain("Take 2");
    expect(name()).toBe("Loop 1");
    await reel().trigger("keydown", { key: "ArrowLeft" });
    expect(name()).toBe("Home");
    expect(announcement()).toBe("Every phrase, reel 1 of 3");
  });

  it("changes the name only when a sideways swipe commits", async () => {
    const { reel, name, announcement, strip } = render();
    // The DOM test host lacks pointer capture. This horizontal drag leaves
    // the inner, vertically scrolling PatternReel uncaptured.
    Object.defineProperty(reel().element, "hasPointerCapture", { value: () => false });
    const touch = (type: string, clientX: number) => strip().element.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", clientX, clientY: 50,
    }));
    touch("pointerdown", 640);
    touch("pointermove", 300);
    await nextTick();
    expect(name()).toBe("Home");
    touch("pointerup", 300);
    await nextTick();
    expect(name()).toBe("Loop 1");
    expect(announcement()).toBe("Loop 1, reel 2 of 3");
  });
});
