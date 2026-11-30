import { HuntValidationError, type HuntQuery } from "@/lib/hunt/hunt";
import { TECHNIQUE_RE } from "@/lib/hunt/fields";
import { isSeverity, severityRank } from "@/lib/cases/severity";

/**
 * Hunt-to-draft-rule graduation (#618, detection-as-code gap 4).
 *
 * A hunt queries the detection store, not normalised events, so it cannot be compiled into
 * a Sigma `selection` in general. What it can do is an assisted draft: the metadata comes
 * from the hunt and the detections it matched, the matching sample is one of those
 * detections' exec events, and the selection is read off that sample (the image, and the
 * hunt's `text` when it is in the command line). A person reviews every draft, it enters
 * the normal PR and CI path, and nothing here merges or ships content.
 *
 * The draft is two files, laid out as `rules/sigma/README.md` and the rule-samples convention want
 * them:
 * `<rule>.yml` and `<rule>.samples.json`. It is checked here the way the engine will check
 * it (`crates/sigma/src/validate.rs`, `eval.rs`): the sample must fire and the negative must
 * not. A draft that cannot be made says why, in `problems`.
 */

export const PLATFORMS = ["linux", "windows", "macos"] as const;
export type Platform = (typeof PLATFORMS)[number];

export type GraduationRequest = {
  platform: Platform;
  /** A benign lookalike that must not fire. Needed when the hunt has no `text` to derive one from. */
  negative?: { image: string; cmdline: string; note?: string };
};

export type GraduationHunt = { id: string; name: string; description: string | null; version: number; query: HuntQuery };

/** The part of a stored detection the exporter reads. */
export type GraduationDetection = { id: string; technique: string; severity: string; event: unknown };

export type DraftFile = { path: string; content: string };

export type GraduationResult =
  | { ok: true; files: DraftFile[]; todo: string[] }
  | { ok: false; problems: string[] };

const FIELD_MAX = 2000;
const REQUEST_FIELDS = ["kind", "platform", "negative"];
const NEGATIVE_FIELDS = ["image", "cmdline", "note"];

/** Validates the body of `POST /api/hunts/[id]/graduate`; throws `HuntValidationError`. */
export function parseGraduationRequest(body: unknown): GraduationRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HuntValidationError("body must be an object");
  }
  const raw = body as Record<string, unknown>;
  rejectUnknownFields(raw, REQUEST_FIELDS, "");
  const request: GraduationRequest = { platform: platformField(raw.platform) };
  if (raw.negative !== undefined) request.negative = negativeField(raw.negative);
  return request;
}

function rejectUnknownFields(raw: Record<string, unknown>, allowed: readonly string[], prefix: string): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw new HuntValidationError(`unknown field "${prefix}${key}"`);
  }
}

function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);
}

function platformField(value: unknown): Platform {
  if (!isPlatform(value)) throw new HuntValidationError(`platform must be one of ${PLATFORMS.join(", ")}`);
  return value;
}

function negativeField(value: unknown): NonNullable<GraduationRequest["negative"]> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HuntValidationError("negative must be an object with image and cmdline");
  }
  const raw = value as Record<string, unknown>;
  rejectUnknownFields(raw, NEGATIVE_FIELDS, "negative.");
  const image = requiredNegativeText(raw.image, "image");
  const cmdline = requiredNegativeText(raw.cmdline, "cmdline");
  if (raw.note === undefined) return { image, cmdline };
  if (typeof raw.note !== "string" || raw.note.length > FIELD_MAX) {
    throw new HuntValidationError(`negative.note must be a string of at most ${FIELD_MAX} characters`);
  }
  return { image, cmdline, note: raw.note };
}

function requiredNegativeText(value: unknown, key: "image" | "cmdline"): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > FIELD_MAX) {
    throw new HuntValidationError(`negative.${key} must be a string of 1 to ${FIELD_MAX} characters`);
  }
  return value;
}

type Exec = { detection: GraduationDetection; image: string; cmdline: string };

function execOf(detection: GraduationDetection): Exec | null {
  const event = detection.event as Record<string, unknown> | null;
  if (typeof event !== "object" || event === null || event.type !== "exec") return null;
  if (typeof event.image_path !== "string" || event.image_path === "") return null;
  if (typeof event.cmdline !== "string" || event.cmdline === "") return null;
  return { detection, image: event.image_path, cmdline: event.cmdline };
}

const contains = (haystack: string, needle: string) => haystack.toLowerCase().includes(needle.toLowerCase());

/** The last path component, whichever separator the platform uses. */
function basename(image: string): { name: string; separator: string } {
  const cut = Math.max(image.lastIndexOf("/"), image.lastIndexOf("\\"));
  return cut < 0
    ? { name: image, separator: "" }
    : { name: image.slice(cut + 1), separator: image[cut] };
}

/** Removes every case-insensitive occurrence of `needle`, and the spaces that leaves doubled. */
function withoutText(cmdline: string, needle: string): string {
  const lower = cmdline.toLowerCase();
  const target = needle.toLowerCase();
  let out = "";
  let from = 0;
  for (let at = lower.indexOf(target); at >= 0; at = lower.indexOf(target, from)) {
    out += cmdline.slice(from, at);
    from = at + target.length;
  }
  return (out + cmdline.slice(from)).replace(/\s{2,}/g, " ").trim();
}

/** YAML single-quoted scalar: the only escape is a doubled quote, and nothing is interpreted. */
const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** A file name from the hunt's name: lowercase letters, digits and underscores. */
export function ruleSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return slug === "" ? "hunt_draft" : slug;
}

/** What the engine will decide for the selection this exporter writes: the same case-insensitive rules. */
function fires(selection: Selection, event: { image: string; cmdline: string }): boolean {
  return (
    event.image.toLowerCase().endsWith(selection.endswith.toLowerCase()) &&
    (selection.contains === undefined || contains(event.cmdline, selection.contains))
  );
}

function mostFrequent(values: string[], tiebreak: (a: string, b: string) => number): string | undefined {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || tiebreak(a[0], b[0]))[0]?.[0];
}

export type Selection = { endswith: string; contains?: string };
type Negative = { image: string; cmdline: string; note: string };
/** A negative sample, and what it adds to the to-do list or the problems. */
type NegativeDraft = { negative: Negative; todo?: string; problem?: string };

/** Everything the rule is made of, once the matching sample is chosen. */
type DraftParts = {
  hunt: GraduationHunt;
  sample: Exec;
  technique: string | undefined;
  level: string | undefined;
  imageName: string;
  /** None when the sample image has no file name to match on: the draft is then refused. */
  selection: Selection | undefined;
  negative: NegativeDraft;
};

/** The parts of a draft that can be written: everything the rule needs is there. */
type CompleteDraft = DraftParts & { technique: string; level: string; selection: Selection };

const isComplete = (parts: DraftParts): parts is CompleteDraft =>
  parts.technique !== undefined && parts.level !== undefined && parts.selection !== undefined;

const NO_EXEC_PROBLEM =
  "None of the detections this hunt matched is a process start (an exec event with an image and a command line), and a Sigma draft can only be built from one. Run the hunt again, or narrow it to detections that carry an exec event.";
const NO_TECHNIQUE_PROBLEM =
  "No matched detection carries an ATT&CK technique id (T1059 or T1059.001), and a rule needs one. Add one to the hunt's techniques or fix the detections' technique.";
const NO_SEVERITY_PROBLEM = "No matched detection carries a severity (low, medium, high, critical).";
const NO_TEXT_SELECTION_TODO =
  "The hunt has no text filter, so the selection matches every start of this image. Narrow it by hand: add a CommandLine condition.";
const CLOSING_TODOS = [
  "falsepositives is a placeholder; list the real known false-positive scenarios.",
  "Set the tactic and coverage tags (`attack.<tactic>`, `synthaea.coverage.<tactic>`) and check the title and description.",
];

/**
 * Builds the draft for `hunt` from `detections` (the sample of its newest run, newest first).
 * Pure: it reads nothing and writes nothing.
 */
export function draftRuleFromHunt(
  hunt: GraduationHunt,
  detections: GraduationDetection[],
  request: GraduationRequest
): GraduationResult {
  const text = hunt.query.text;
  const execs = detections.map(execOf).filter((e): e is Exec => e !== null);
  if (execs.length === 0) return { ok: false, problems: [NO_EXEC_PROBLEM] };

  // The matching sample: the newest exec the selection will hold for. With a text filter, one that has the text.
  const sample = text ? execs.find((e) => contains(e.cmdline, text)) : execs[0];
  if (!sample) return { ok: false, problems: [textNotInAnyCommandLine(text, execs.length)] };

  const imageName = basename(sample.image).name;
  const parts: DraftParts = {
    hunt,
    sample,
    technique: draftTechnique(hunt.query.techniques, detections),
    level: draftLevel(hunt.query.severities, detections),
    imageName,
    selection: draftSelection(sample.image, text),
    negative: draftNegative(request.negative, sample, text, imageName),
  };
  const problems = draftProblems(parts);
  if (problems.length > 0 || !isComplete(parts)) return { ok: false, problems };
  return { ok: true, files: draftFiles(parts, request.platform), todo: draftTodo(parts) };
}

/**
 * The selection the rule fires on: the sample image's file name with the separator before it,
 * and the hunt's text in the command line when it has one. None for an image with no file name
 * (`/`, `C:\Windows\`): a selection on the bare separator would match nearly every start.
 */
export function draftSelection(image: string, text: string | undefined): Selection | undefined {
  const { name, separator } = basename(image);
  if (name === "") return undefined;
  return { endswith: `${separator}${name}`, ...(text ? { contains: text } : {}) };
}

function textNotInAnyCommandLine(text: string | undefined, execCount: number): string {
  return `The hunt's text “${text}” is not in the command line of any of the ${execCount} matched exec events, so the draft has no sample to fire on. The text is matched against the whole stored event; a rule can only match the image and the command line.`;
}

/** The ATT&CK technique: the commonest among the matches, within the hunt's own list when it has one. */
function draftTechnique(listed: string[] | undefined, detections: GraduationDetection[]): string | undefined {
  const techniques = detections
    .map((d) => d.technique)
    .filter((t) => TECHNIQUE_RE.test(t) && (!listed || listed.some((l) => t === l || t.startsWith(`${l}.`))));
  return mostFrequent(techniques, (a, b) => a.localeCompare(b));
}

/** The level: the hunt's single severity, else the commonest among the matches (the higher on a tie). */
function draftLevel(severities: string[] | undefined, detections: GraduationDetection[]): string | undefined {
  if (severities?.length === 1) return severities[0];
  return mostFrequent(
    detections.map((d) => d.severity).filter(isSeverity),
    (a, b) => severityRank(b) - severityRank(a)
  );
}

/** The negative sample: given, or derived by taking the hunt's text out of the matching one. */
function draftNegative(
  supplied: GraduationRequest["negative"],
  sample: Exec,
  text: string | undefined,
  imageName: string
): NegativeDraft {
  if (supplied) return { negative: { note: "A benign lookalike supplied with the export.", ...supplied } };
  if (text) {
    const stripped = withoutText(sample.cmdline, text);
    return {
      negative: {
        image: sample.image,
        cmdline: stripped === "" ? imageName : stripped,
        note: "DRAFT: the matching command line with the hunt's text removed. Replace it with a real benign lookalike that probes the boundary of the rule.",
      },
      todo: "The negative sample is derived (the matching command line without the text); replace it with a real benign lookalike.",
    };
  }
  return {
    negative: { image: sample.image, cmdline: sample.cmdline, note: "" },
    problem:
      "The hunt has no text filter, so there is nothing to derive a negative sample from. Send one as `negative` ({ image, cmdline }): a benign process start the rule must not fire on.",
  };
}

/** Why the draft cannot be made, in the order a person fixes them; the engine's check only runs on an otherwise sound draft. */
function draftProblems(parts: DraftParts): string[] {
  const problems = [
    ...(parts.technique ? [] : [NO_TECHNIQUE_PROBLEM]),
    ...(parts.level ? [] : [NO_SEVERITY_PROBLEM]),
    ...(parts.selection ? [] : [`The sample image “${parts.sample.image}” has no file name to match on.`]),
    ...(parts.negative.problem ? [parts.negative.problem] : []),
    ...unsafeScalarProblems(parts),
  ];
  if (problems.length > 0 || !parts.selection) return problems;
  return engineVerdictProblems(parts.selection, parts.sample, parts.negative.negative);
}

/** What the YAML and JSON cannot carry safely. */
function unsafeScalarProblems({ hunt, sample, negative: { negative } }: DraftParts): string[] {
  const scalars: [string, string][] = [
    ["the hunt name", hunt.name],
    ["the sample image", sample.image],
    ["the sample command line", sample.cmdline],
    ["the negative image", negative.image],
    ["the negative command line", negative.cmdline],
  ];
  if (hunt.query.text) scalars.push(["the hunt text", hunt.query.text]);
  return scalars
    .filter(([, value]) => /[\u0000-\u001f\u007f]/.test(value))
    .map(([what]) => `${what} contains a line break or a control character, which the draft cannot carry; fix it first.`);
}

/** The engine's verdict, reproduced: the sample fires, the negative does not. */
function engineVerdictProblems(selection: Selection, sample: Exec, negative: Negative): string[] {
  const problems: string[] = [];
  if (!fires(selection, sample)) problems.push("Internal check failed: the draft's selection does not fire on its own matching sample.");
  if (fires(selection, negative)) {
    problems.push(
      `The negative sample (${negative.image}: ${negative.cmdline}) fires on the draft's own selection, so the rule would never pass its negative check. Send a lookalike that the selection ignores.`
    );
  }
  return problems;
}

function draftTodo({ selection, negative }: CompleteDraft): string[] {
  return [
    ...(selection.contains === undefined ? [NO_TEXT_SELECTION_TODO] : []),
    ...(negative.todo ? [negative.todo] : []),
    ...CLOSING_TODOS,
  ];
}

function draftFiles(parts: CompleteDraft, platform: Platform): DraftFile[] {
  const base = `rules/sigma/${platform}/${ruleSlug(parts.hunt.name)}`;
  return [
    { path: `${base}.yml`, content: ruleYaml(parts) },
    { path: `${base}.samples.json`, content: samplesJson(parts.sample, parts.negative.negative) },
  ];
}

function ruleDescription({ hunt, imageName }: DraftParts): string {
  const text = hunt.query.text;
  return hunt.description?.trim()
    ? `${hunt.description.trim().replace(/\s+/g, " ")} Graduated from a saved hunt; review before merging.`
    : `Graduated from a saved hunt; review before merging. Matches ${imageName} starts${text ? ` whose command line contains ${text}` : ""}.`;
}

function ruleYaml(parts: CompleteDraft): string {
  const { hunt, selection, technique, level } = parts;
  return [
    `# DRAFT graduated from hunt ${hunt.id} (query version ${hunt.version}). A person reviews it; it enters the normal PR and CI path.`,
    `title: ${quote(hunt.name)}`,
    `description: ${quote(ruleDescription(parts))}`,
    "tags:",
    `  - attack.${technique.toLowerCase()}`,
    `level: ${level}`,
    "falsepositives:",
    "  - 'TODO(analyst): the known benign scenarios for this rule.'",
    "detection:",
    "  selection:",
    `    Image|endswith: ${quote(selection.endswith)}`,
    ...(selection.contains !== undefined ? [`    CommandLine|contains: ${quote(selection.contains)}`] : []),
    "  condition: selection",
    "",
  ].join("\n");
}

function samplesJson(sample: Exec, negative: Negative): string {
  const samples = {
    matching: { image: sample.image, cmdline: sample.cmdline },
    non_matching: { image: negative.image, cmdline: negative.cmdline, note: negative.note },
  };
  return `${JSON.stringify(samples, null, 2)}\n`;
}
