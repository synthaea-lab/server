import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { activeHref, NAV_SECTIONS } from "@/lib/ui/navigation";

const APP = path.resolve(__dirname, "../../app");

describe("activeHref", () => {
  it("marks the overview only on the overview itself", () => {
    expect(activeHref("/console")).toBe("/console");
    expect(activeHref("/console/")).toBe("/console");
    expect(activeHref("/console/cases")).not.toBe("/console");
  });
  it("marks a section on its detail pages, and the deepest section that holds the page", () => {
    expect(activeHref("/console/cases/3f2a")).toBe("/console/cases");
    expect(activeHref("/console/hunts/abc/matches")).toBe("/console/hunts");
    expect(activeHref("/console/hunts/search")).toBe("/console/hunts");
    expect(activeHref("/console/hosts/9ff5220c")).toBe("/console/hosts");
  });
  it("does not take a page for a section that only shares a prefix of its name", () => {
    expect(activeHref("/console/cases-archive")).toBeNull();
  });
  it("marks a fleet case as a case: the two are one list", () => {
    expect(activeHref("/console/fleet-cases")).toBe("/console/cases");
    expect(activeHref("/console/fleet-cases/1")).toBe("/console/cases");
  });
  // The old header linked to /console/agents and /console/detections, which never existed.
  it("links only to pages that exist, each once", () => {
    const hrefs = NAV_SECTIONS.flatMap((section) => section.items.map((item) => item.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const href of hrefs) {
      expect(existsSync(path.join(APP, href, "page.tsx")), href).toBe(true);
    }
  });
});
