import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * A body that is not JSON is the caller's fault and never succeeds on retry: every route that
 * reads a JSON body answers it with 400, never the 500 an unhandled `SyntaxError` became (SV-005).
 */
const db = vi.hoisted(() => ({
  agent: { findUnique: vi.fn() },
  member: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
/** The corpus submit route reads its agent through Drizzle. */
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/ingest/agent-enrollment", () => ({
  findEnrolledAgent: vi.fn(async () => ({ id: "agent-db", tenantId: "t1", ring: "prod" })),
}));

import { POST as assignRing } from "@/app/api/agents/[agentId]/ring/route";
import { POST as rollBackContent } from "@/app/api/content/rollback/route";
import { POST as releaseContent } from "@/app/api/content/release/route";
import { POST as haltContent } from "@/app/api/content/halt/route";
import { POST as finalizeCorpus } from "@/app/api/corpus/finalize/route";
import { POST as submitCorpus } from "@/app/api/corpus/submit/route";
import { POST as createRelease } from "@/app/api/release/route";
import { POST as enrollAgent } from "@/app/api/enrollment/route";
import { POST as registerDecoys } from "@/app/api/ingest/decoy/route";

const PROXY_SECRET = "test-proxy-secret";
const adminHeaders = { "x-tenant-id": "t1", "x-user-id": "u1" };
const agentHeaders = {
  "X-Proxy-Secret": PROXY_SECRET,
  "X-Client-Cert-Verified": "SUCCESS",
  "X-Client-Cert-Subject": "CN=agent-1,O=synthaea",
};

type PostHandler = (req: NextRequest) => Promise<Response>;

const routes: [string, PostHandler, Record<string, string>][] = [
  ["agents/a1/ring", (req) => assignRing(req, { params: { agentId: "a1" } }), adminHeaders],
  ["content/rollback", rollBackContent, adminHeaders],
  ["content/release", releaseContent, adminHeaders],
  ["content/halt", haltContent, adminHeaders],
  ["corpus/finalize", finalizeCorpus, adminHeaders],
  ["corpus/submit", submitCorpus, agentHeaders],
  ["release", createRelease, adminHeaders],
  ["enrollment", enrollAgent, adminHeaders],
  ["ingest/decoy", registerDecoys, agentHeaders],
];

const malformedRequest = (path: string, headers: Record<string, string>) =>
  new NextRequest(`http://localhost/api/${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: "{not json",
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.NGINX_PROXY_SECRET = PROXY_SECRET;
  db.member.findFirst.mockResolvedValue({ role: "owner" });
  db.agent.findUnique.mockResolvedValue({ id: "agent-db", tenantId: "t1", ring: "prod" });
});

describe.each(routes)("POST /api/%s with a body that is not JSON", (path, handler, headers) => {
  it("answers 400 with the shared invalid-body error", async () => {
    const res = await handler(malformedRequest(path, headers));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Request body is not valid JSON" });
  });
});

describe("the body read on an admin route", () => {
  it("still comes after the role check: a plain member gets 403 for a malformed body", async () => {
    db.member.findFirst.mockResolvedValue({ role: "member" });
    const res = await assignRing(malformedRequest("agents/a1/ring", adminHeaders), { params: { agentId: "a1" } });
    expect(res.status).toBe(403);
  });
});
