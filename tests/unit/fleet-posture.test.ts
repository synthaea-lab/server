import { describe, expect, it } from "vitest";
import type { FleetAgent } from "@/lib/fleet/fleet";
import { foldPosture } from "@/lib/fleet/posture";

const agent = (id: string): FleetAgent => ({ id, hostname: id, ring: "prod", version: null, lastSeen: "2026-11-30T10:00:00Z", enrolledAt: "2026-11-01T10:00:00Z", status: "healthy", health: null });
const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 9, minute));
const detection = (agentId: string, caseId: string, technique: string, severity: string, minute: number) => ({ agentId, caseId, technique, severity, timestamp: at(minute) });

describe("foldPosture", () => {
  it("puts hosts under attack first, worst then latest, and leaves the rest in the fleet's order", () => {
    const hosts = foldPosture(
      [agent("quiet"), agent("high-old"), agent("critical"), agent("high-new")],
      [
        detection("high-old", "c1", "T1059.001", "high", 1),
        detection("critical", "c2", "T1003.001", "critical", 2),
        detection("high-new", "c3", "T1059.001", "medium", 3),
        detection("high-new", "c3", "T1547.001", "high", 4),
      ]
    );
    expect(hosts.map((h) => h.agent.id)).toEqual(["critical", "high-new", "high-old", "quiet"]);
    expect(hosts[3]).toMatchObject({ threat: null, openCases: 0, tactics: [], lastActivity: null });
  });

  it("says how far an attack got: its tactics in the order of an intrusion, once each", () => {
    const [host] = foldPosture(
      [agent("h")],
      [detection("h", "c", "T1486", "critical", 9), detection("h", "c", "T1059.001", "high", 1), detection("h", "d", "T1059.003", "low", 2)]
    );
    expect(host).toMatchObject({ threat: "critical", openCases: 2, tactics: ["TA0002", "TA0040"], lastActivity: at(9), latestCaseId: "c" });
  });
});
