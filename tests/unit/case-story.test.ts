import { describe, expect, it } from "vitest";
import { baseName, laneLabels, layoutForest, processForest, timeFraction, type StoryDetection } from "@/lib/cases/story";
import { byTactic, tacticOf, techniqueUrl } from "@/lib/attack/tactics";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 9, minute));

function exec(id: string, minute: number, pid: number, ppid: number, image: string, parent: string, extra: Record<string, unknown> = {}): StoryDetection {
  return {
    id,
    agentId: "h1",
    timestamp: at(minute),
    technique: "T1059.001",
    severity: "high",
    meta: { title: `rule ${id}` },
    event: { type: "exec", meta: { pid, ppid }, image_path: image, parent_image_path: parent, ...extra },
  };
}

describe("processForest", () => {
  it("joins a child to its parent by process id on the same host", () => {
    const [root] = processForest([
      exec("a", 1, 100, 1, "C:\\Windows\\powershell.exe", "C:\\Office\\OUTLOOK.EXE"),
      exec("b", 2, 200, 100, "C:\\Windows\\rundll32.exe", "C:\\Windows\\powershell.exe"),
    ]);
    expect(root.image).toBe("C:\\Office\\OUTLOOK.EXE");
    const [powershell] = root.children;
    expect(powershell.marks.map((m) => m.title)).toEqual(["rule a"]);
    expect(powershell.children[0]).toMatchObject({ image: "C:\\Windows\\rundll32.exe", link: "pid" });
  });

  it("guesses the parent from its image when its id is not in the case, and says it guessed", () => {
    const [root] = processForest([
      exec("a", 1, 100, 1, "C:\\Windows\\powershell.exe", "C:\\Office\\OUTLOOK.EXE"),
      exec("b", 2, 200, 999, "C:\\Windows\\reg.exe", "c:\\windows\\POWERSHELL.EXE"),
    ]);
    expect(root.children[0].children[0]).toMatchObject({ image: "C:\\Windows\\reg.exe", link: "inferred" });
  });

  it("keeps hosts apart, and collects each process's detections and targets once", () => {
    const other = { ...exec("c", 3, 100, 1, "/bin/sh", "/usr/sbin/nginx"), agentId: "h2" };
    const curl = exec("d", 4, 300, 100, "/usr/bin/curl", "/bin/sh", { type: "connect", daddr: "203.0.113.7", dport: 443 });
    const roots = processForest([exec("a", 1, 100, 1, "/bin/sh", "/usr/sbin/nginx"), other, curl, { ...curl, id: "e" }]);
    expect(roots.map((r) => r.hostId)).toEqual(["h1", "h2"]);
    const sh = roots[0].children[0];
    expect(sh.children[0].targets).toEqual(["203.0.113.7:443"]);
    expect(sh.children[0].marks).toHaveLength(2);
  });

  it("survives events with no process id, and never joins a process to itself", () => {
    const roots = processForest([
      { id: "x", agentId: "h1", timestamp: at(1), technique: "T1078", severity: "low", event: { type: "auth" } },
      exec("y", 2, 5, 5, "/bin/sh", "/bin/sh"),
    ]);
    expect(roots.length).toBeGreaterThanOrEqual(2);
  });
});

describe("layoutForest", () => {
  it("puts each generation in its own column and a parent on its first child's row", () => {
    const roots = processForest([
      exec("a", 1, 100, 1, "powershell.exe", "outlook.exe"),
      exec("b", 2, 200, 100, "rundll32.exe", "powershell.exe"),
      exec("c", 3, 300, 100, "reg.exe", "powershell.exe"),
    ]);
    const layout = layoutForest(roots);
    const box = (image: string) => layout.boxes.find((b) => b.kind === "process" && b.node.image === image);
    expect(box("outlook.exe")).toMatchObject({ column: 0, row: 0 });
    expect(box("powershell.exe")).toMatchObject({ column: 1, row: 0 });
    expect(box("rundll32.exe")).toMatchObject({ column: 2, row: 0 });
    expect(box("reg.exe")).toMatchObject({ column: 2, row: 1 });
    expect(layout).toMatchObject({ columns: 3, rows: 2 });
    expect(layout.links).toHaveLength(3);
  });
});

describe("story helpers", () => {
  it("names a node by the last part of its path, on either kind of separator", () => {
    expect(baseName("C:\\Windows\\System32\\cmd.exe")).toBe("cmd.exe");
    expect(baseName("/usr/bin/curl")).toBe("curl");
  });
  it("places a moment on a timeline, one moment in the middle", () => {
    expect(timeFraction(at(5), at(0), at(10))).toBe(0.5);
    expect(timeFraction(at(3), at(3), at(3))).toBe(0.5);
  });
});

describe("tactics", () => {
  it("files a technique and its sub-techniques under one tactic, and an unknown one under none", () => {
    expect(tacticOf("T1003.001")).toBe("TA0006");
    expect(tacticOf("t1486")).toBe("TA0040");
    expect(tacticOf("T9999")).toBeNull();
  });
  it("groups by tactic in the order of an intrusion, unknown techniques last", () => {
    const groups = byTactic([{ technique: "T1486" }, { technique: "T9999" }, { technique: "T1059.001" }, { technique: "T1547.001" }]);
    expect(groups.map((g) => g.name)).toEqual(["Execution", "Persistence", "Impact", "Other"]);
  });
  it("links to ATT&CK's page of a sub-technique", () => {
    expect(techniqueUrl("T1003.001")).toBe("https://attack.mitre.org/techniques/T1003/001/");
  });
});

describe("laneLabels", () => {
  it("labels points far enough apart one each", () => {
    expect(laneLabels([0, 100, 200], 60)).toEqual([
      { index: 0, more: 0 },
      { index: 1, more: 0 },
      { index: 2, more: 0 },
    ]);
  });
  it("gives a run of close points one label that counts the rest, measured from the run's first point", () => {
    expect(laneLabels([0, 10, 20, 70, 80, 200], 60)).toEqual([
      { index: 0, more: 2 },
      { index: 3, more: 1 },
      { index: 5, more: 0 },
    ]);
  });
  it("labels nothing on an empty lane", () => {
    expect(laneLabels([], 60)).toEqual([]);
  });
});
