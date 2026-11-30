import { describe, expect, it } from "vitest";
import { caseStatusLabel, caseStatusTone, severityTone, SEVERITY_ORDER } from "@/lib/ui/tone";

describe("severityTone", () => {
  it("gives each known severity its own tone, most severe the strongest, and an unknown one neutral", () => {
    expect(SEVERITY_ORDER.map(severityTone)).toEqual(["danger", "warning", "caution", "info"]);
    expect(severityTone("weird")).toBe("neutral");
  });
});

describe("caseStatusTone", () => {
  it("marks an open case as needing a person and a closed one as settled", () => {
    expect(caseStatusTone("open")).toBe("danger");
    expect(caseStatusTone("investigating")).toBe("caution");
    expect(caseStatusTone("resolved")).toBe("success");
    expect(caseStatusTone("false_positive")).toBe("neutral");
    expect(caseStatusTone("weird")).toBe("neutral");
  });
});

describe("caseStatusLabel", () => {
  it("writes a stored status as a person reads it, and an unknown one as stored", () => {
    expect(caseStatusLabel("false_positive")).toBe("False positive");
    expect(caseStatusLabel("open")).toBe("Open");
    expect(caseStatusLabel("weird")).toBe("weird");
  });
});

describe("lookups keyed by stored data", () => {
  // A plain-object table once answered `constructor` with Object.prototype's function.
  it("treat a prototype name as unknown, never as a member of Object.prototype", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(severityTone(name), name).toBe("neutral");
      expect(caseStatusTone(name), name).toBe("neutral");
      expect(caseStatusLabel(name), name).toBe(name);
    }
  });
});
