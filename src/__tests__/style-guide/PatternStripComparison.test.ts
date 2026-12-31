import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { expect, it } from "vitest";
import Specimen from "@/style-guide/compounds/CompoundPatternStrip.vue";

it("compares contour visibility without losing the Loop member's spoken context or action", async () => {
  const page = mount(Specimen, { global: { plugins: [createPinia()] } });
  const comparison = page.get(".strip-contour");
  const strips = comparison.findAll(".pattern-strip");
  expect(strips).toHaveLength(2);
  expect(strips[0].get(".pattern-strip__detail").text()).toBe("Do Re Mi");
  expect(strips[1].find(".pattern-strip__detail").exists()).toBe(false);
  for (const strip of strips) {
    const title = strip.get(".pattern-strip__identity");
    expect(title.attributes("aria-label")).toBe("Select Take 7, in Loop 2, Do Re Mi, acoustic guitar nylon, root C4");
    expect(strip.get(".pattern-strip__shelf").text()).toBe("Loop 2");
    expect(strip.get(".pattern-strip__instrument").text()).toBe("acoustic guitar nylon");
    expect(strip.findAll(".loop-dial__arc")).toHaveLength(3);
    await title.trigger("click");
    expect(comparison.get("output").text()).toContain("Select Take 7");
    await strip.get('button[aria-label="Open Take 7 in Strudel"]').trigger("click");
    expect(comparison.get("output").text()).toContain("Open Take 7");
  }
  page.unmount();
});
