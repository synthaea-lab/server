import { describe, expect, it } from "vitest";
import { extractGraphFacts } from "@/lib/graph";

// Pins the exact facts (order included) `extractGraphFacts` yields per event type, so a
// restructuring of the extractor cannot silently change a node's label, attrs or key.
const AT = new Date("2026-10-09T10:00:00Z");
const SHA = "B".repeat(64);
const host = { kind: "host", key: "h" } as const;
const meta = { pid: 100, ppid: 1, comm: "curl", timestamp_ns: 7 };

describe("extractGraphFacts exact output", () => {
  it("an exec with a hash and a parent generation", () => {
    const graph = extractGraphFacts(
      "h",
      {
        type: "exec",
        meta: { ...meta, process_generation: 42, parent_process_generation: 9 },
        image_path: "/usr/bin/curl",
        sha256: SHA,
        parent_image_path: "/bin/bash",
        parent_comm: "bash",
      },
      AT
    );
    const proc = { kind: "process", key: "h:100:42" };
    const file = { kind: "file", key: `sha256:${"b".repeat(64)}` };
    const parent = { kind: "process", key: "h:1:9" };
    expect(graph).toEqual({
      nodes: [
        { ...proc, label: "/usr/bin/curl", attrs: { comm: "curl", image_path: "/usr/bin/curl" }, at: AT },
        { ...host, label: "h", attrs: {}, at: AT },
        { ...file, label: "/usr/bin/curl", attrs: {}, at: AT },
        { ...parent, label: "/bin/bash", attrs: {}, at: AT },
      ],
      edges: [
        { kind: "ran_on", from: file, to: host, at: AT },
        { kind: "opened", from: proc, to: file, at: AT },
        { kind: "spawned", from: parent, to: proc, at: AT },
      ],
    });
  });

  it("an exec without comm or parent generation keys the parent at tick 0 and labels it by comm", () => {
    const graph = extractGraphFacts(
      "h",
      { type: "exec", meta: { pid: 100, ppid: 1, timestamp_ns: 7 }, image_path: "/x", parent_comm: "sh" },
      AT
    );
    expect(graph.nodes[0]).toEqual({ kind: "process", key: "h:100:7", label: "/x", attrs: { comm: "", image_path: "/x" }, at: AT });
    expect(graph.nodes[3]).toEqual({ kind: "process", key: "h:1:0", label: "sh", attrs: {}, at: AT });
  });

  it("an exec with a parent label but no numeric ppid has no parent", () => {
    const graph = extractGraphFacts("h", { type: "exec", meta: { pid: 100, ppid: "1" }, image_path: "/x", parent_comm: "sh" }, AT);
    expect(graph.nodes.map((n) => n.key)).toEqual(["h:100:0", "h", "path:/x"]);
    expect(graph.edges.map((e) => e.kind)).toEqual(["ran_on", "opened"]);
  });

  it.each([
    ["an exec without a pid", { type: "exec", meta: { comm: "x" }, image_path: "/x" }],
    ["an exec without an image", { type: "exec", meta }],
    ["a file_open without a comm", { type: "file_open", meta: { pid: 1 }, path: "/p" }],
    ["a file_open without a path", { type: "file_open", meta }],
    ["a connect with an object port", { type: "connect", meta, daddr: "1.2.3.4", dport: {} }],
    ["a connect without an address", { type: "connect", meta, dport: 1 }],
    ["a dns_query with an empty query", { type: "dns_query", meta, query: "" }],
    ["a dns_query without a pid", { type: "dns_query", meta: { comm: "x" }, query: "a.b" }],
    ["a session without a user", { type: "session", meta }],
    ["an exec whose meta is not an object", { type: "exec", meta: 5, image_path: "/x" }],
  ])("%s yields nothing", (_label, event) => {
    expect(extractGraphFacts("h", event, AT)).toEqual({ nodes: [], edges: [] });
  });

  it("a file_open", () => {
    const proc = { kind: "process", key: "h:100:7" };
    const file = { kind: "file", key: "path:c:\\temp\\a.txt" };
    expect(extractGraphFacts("h", { type: "file_open", meta, path: "C:\\Temp\\A.txt" }, AT)).toEqual({
      nodes: [
        { ...proc, label: "curl", attrs: { comm: "curl" }, at: AT },
        { ...file, label: "C:\\Temp\\A.txt", attrs: {}, at: AT },
      ],
      edges: [{ kind: "opened", from: proc, to: file, at: AT }],
    });
  });

  it("a connect with a string port", () => {
    const proc = { kind: "process", key: "h:100:7" };
    const net = { kind: "network", key: "tcp:::1:80" };
    expect(extractGraphFacts("h", { type: "connect", meta, daddr: "::1", dport: "80" }, AT)).toEqual({
      nodes: [
        { ...proc, label: "curl", attrs: { comm: "curl" }, at: AT },
        { ...net, label: "::1:80", attrs: {}, at: AT },
      ],
      edges: [{ kind: "connected_to", from: proc, to: net, at: AT }],
    });
  });

  it("a dns_query", () => {
    const proc = { kind: "process", key: "h:100:7" };
    const domain = { kind: "network", key: "dns:a.example" };
    expect(extractGraphFacts("h", { type: "dns_query", meta, query: "A.Example." }, AT)).toEqual({
      nodes: [
        { ...proc, label: "curl", attrs: { comm: "curl" }, at: AT },
        { ...domain, label: "a.example", attrs: {}, at: AT },
      ],
      edges: [{ kind: "resolved", from: proc, to: domain, at: AT }],
    });
  });

  it("a session needs no process", () => {
    const identity = { kind: "identity", key: "bob" };
    expect(extractGraphFacts("h", { type: "session", target_user: "bob" }, AT)).toEqual({
      nodes: [
        { ...host, label: "h", attrs: {}, at: AT },
        { ...identity, label: "bob", attrs: {}, at: AT },
      ],
      edges: [{ kind: "logged_in", from: identity, to: host, at: AT }],
    });
  });

  it("a successful logon carries the account SID when there is one", () => {
    const identity = { kind: "identity", key: "alice" };
    const event = { type: "auth", outcome: "success", kind: "logon", target_user: "alice", target_user_sid: "S-1-5-21" };
    expect(extractGraphFacts("h", event, AT)).toEqual({
      nodes: [
        { ...host, label: "h", attrs: {}, at: AT },
        { ...identity, label: "alice", attrs: { sid: "S-1-5-21" }, at: AT },
      ],
      edges: [{ kind: "logged_in", from: identity, to: host, at: AT }],
    });
  });
});
