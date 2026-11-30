import { describe, expect, it } from "vitest";
import { caseEntities } from "@/lib/cases/case-entities";

describe("caseEntities", () => {
  it("lists each host, account, file and technique once, in the order the detections show them", () => {
    const exec = (sha256: string, image: string, user: string) => ({ type: "exec", sha256, image_path: image, user });
    const entities = caseEntities([
      { agentId: "h1", technique: "T1059.001", event: exec("aa", "powershell.exe", "CORP\\m") },
      { agentId: "h1", technique: "T1003.001", event: exec("bb", "rundll32.exe", "CORP\\m") },
      { agentId: "h2", technique: "T1059.001", event: exec("aa", "powershell.exe", "SYSTEM") },
    ]);
    expect(entities).toEqual({
      hostIds: ["h1", "h2"],
      users: ["CORP\\m", "SYSTEM"],
      files: [
        { sha256: "aa", image: "powershell.exe" },
        { sha256: "bb", image: "rundll32.exe" },
      ],
      techniques: ["T1059.001", "T1003.001"],
    });
  });
  it("keeps hosts and techniques of a detection whose event carries nothing else", () => {
    expect(caseEntities([{ agentId: "h1", technique: "T1486", event: null }])).toEqual({ hostIds: ["h1"], users: [], files: [], techniques: ["T1486"] });
  });
});
