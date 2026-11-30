/**
 * What the console shows of a fleet case (#62). Pure, and safe to import from a client component:
 * no database, no Node. The wording is tested without rendering anything.
 */

export type EntityLike = { kind: string; key: string };

/**
 * One entity a fleet case joined on, as a short label and the full value for a tooltip. A hash
 * is cut to 12 characters (enough to recognise, not to read); the detail page prints it whole.
 * The result is text: it is escaped where it is rendered, never trusted as markup.
 */
export function describeEntity(entity: EntityLike): { label: string; title: string } {
  if (entity.kind === "sha256") return { label: `file ${entity.key.slice(0, 12)}…`, title: entity.key };
  if (entity.kind === "identity") return { label: `account ${entity.key}`, title: entity.key };
  return { label: `${entity.kind} ${entity.key}`, title: entity.key };
}
