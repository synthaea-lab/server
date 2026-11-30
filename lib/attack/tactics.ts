/**
 * MITRE ATT&CK (Enterprise) tactics, in the order an intrusion goes through them, and the tactic
 * the console files a technique under. A technique that serves several tactics is filed under the
 * one it is most often detected for; one the table does not know is "Other", never a guess.
 * Pure, and safe in a client bundle.
 */

export const TACTICS = [
  { id: "TA0001", name: "Initial access" },
  { id: "TA0002", name: "Execution" },
  { id: "TA0003", name: "Persistence" },
  { id: "TA0004", name: "Privilege escalation" },
  { id: "TA0005", name: "Defense evasion" },
  { id: "TA0006", name: "Credential access" },
  { id: "TA0007", name: "Discovery" },
  { id: "TA0008", name: "Lateral movement" },
  { id: "TA0009", name: "Collection" },
  { id: "TA0011", name: "Command and control" },
  { id: "TA0010", name: "Exfiltration" },
  { id: "TA0040", name: "Impact" },
] as const;

export type TacticId = (typeof TACTICS)[number]["id"];

/** The technique (not sub-technique) id → its tactic. */
const TECHNIQUE_TACTIC: Record<string, TacticId> = {
  T1566: "TA0001", T1190: "TA0001", T1133: "TA0001", T1189: "TA0001", T1195: "TA0001", T1199: "TA0001",
  T1059: "TA0002", T1203: "TA0002", T1204: "TA0002", T1047: "TA0002", T1129: "TA0002", T1569: "TA0002", T1106: "TA0002",
  T1053: "TA0003", T1543: "TA0003", T1547: "TA0003", T1546: "TA0003", T1136: "TA0003", T1098: "TA0003", T1505: "TA0003", T1574: "TA0003", T1037: "TA0003", T1176: "TA0003",
  T1548: "TA0004", T1068: "TA0004", T1134: "TA0004", T1055: "TA0004",
  T1562: "TA0005", T1070: "TA0005", T1027: "TA0005", T1036: "TA0005", T1218: "TA0005", T1112: "TA0005", T1140: "TA0005", T1222: "TA0005", T1564: "TA0005", T1553: "TA0005", T1497: "TA0005",
  T1003: "TA0006", T1110: "TA0006", T1555: "TA0006", T1552: "TA0006", T1558: "TA0006", T1056: "TA0006", T1212: "TA0006",
  T1082: "TA0007", T1083: "TA0007", T1087: "TA0007", T1057: "TA0007", T1018: "TA0007", T1016: "TA0007", T1049: "TA0007", T1033: "TA0007", T1069: "TA0007", T1012: "TA0007", T1046: "TA0007", T1518: "TA0007",
  T1021: "TA0008", T1570: "TA0008", T1210: "TA0008", T1078: "TA0008", T1550: "TA0008",
  T1005: "TA0009", T1560: "TA0009", T1113: "TA0009", T1114: "TA0009", T1119: "TA0009", T1039: "TA0009",
  T1071: "TA0011", T1105: "TA0011", T1090: "TA0011", T1572: "TA0011", T1219: "TA0011", T1095: "TA0011", T1573: "TA0011", T1568: "TA0011",
  T1041: "TA0010", T1048: "TA0010", T1567: "TA0010", T1020: "TA0010",
  T1486: "TA0040", T1490: "TA0040", T1485: "TA0040", T1489: "TA0040", T1491: "TA0040", T1496: "TA0040", T1529: "TA0040", T1561: "TA0040",
};

/** The tactic a technique id (`T1059` or `T1059.001`) is filed under, or null when the table does not know it. */
export function tacticOf(technique: string): TacticId | null {
  return TECHNIQUE_TACTIC[technique.split(".")[0].toUpperCase()] ?? null;
}

/** ATT&CK's own page for a technique or sub-technique. */
export function techniqueUrl(technique: string): string {
  return `https://attack.mitre.org/techniques/${technique.replace(".", "/")}/`;
}

/** ATT&CK's own page for a tactic. */
export function tacticUrl(tactic: TacticId): string {
  return `https://attack.mitre.org/tactics/${tactic}/`;
}

/** Items grouped by tactic, in the tactics' order; unknown techniques last, under null. */
export function byTactic<T extends { technique: string }>(items: T[]): { tactic: TacticId | null; name: string; items: T[] }[] {
  const groups = new Map<TacticId | null, T[]>();
  for (const item of items) {
    const tactic = tacticOf(item.technique);
    groups.set(tactic, [...(groups.get(tactic) ?? []), item]);
  }
  const known = TACTICS.filter((tactic) => groups.has(tactic.id)).map((tactic) => ({ tactic: tactic.id as TacticId | null, name: tactic.name, items: groups.get(tactic.id) ?? [] }));
  const other = groups.get(null);
  return other ? [...known, { tactic: null, name: "Other", items: other }] : known;
}
