import { randomUUID } from "node:crypto";
import type { Executor } from "@/lib/db";
import { notificationChannels } from "@/lib/db/schema";
import { sealSecret, sealUrl } from "@/lib/notify/secret";

export const NOTIFY_KEY = "k1:" + "11".repeat(32);
export const NOTIFY_ENV = { NOTIFY_SECRET_KEY: NOTIFY_KEY };

/** A channel as the create route would write it: the URL and the secret sealed, the host in clear. */
export async function makeChannel(
  db: Executor,
  tenantId: string,
  over: Record<string, unknown> & { url?: string; secret?: string } = {}
) {
  const { url = "https://hooks.example.com/x", secret = "whsec_x", ...rest } = over;
  const id = randomUUID();
  const sealedSecret = sealSecret(secret, id, NOTIFY_ENV)!;
  const sealedUrl = sealUrl(url, id, NOTIFY_ENV)!;
  const [channel] = await db
    .insert(notificationChannels)
    .values({
      id,
      tenantId,
      host: new URL(url).host,
      urlKeyId: sealedUrl.keyId,
      urlSealed: sealedUrl.sealed,
      secretKeyId: sealedSecret.keyId,
      secretSealed: sealedSecret.sealed,
      events: ["host.degraded", "host.silent", "host.recovered", "hunt.new_matches"],
      // Prisma wrote an empty list for a list column a create left out; the column has no default.
      huntIds: [],
      createdBy: "u",
      ...rest,
    })
    .returning();
  return channel;
}
