import { describe, expect, it } from "vitest";
import { eventSummary } from "@/lib/detections/event-summary";

describe("eventSummary", () => {
  it("reads a process start: parent, image, command line, user and hash", () => {
    expect(
      eventSummary({
        type: "exec",
        meta: { pid: 9, comm: "powershell.exe" },
        image_path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        parent_image_path: "C:\\Program Files\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE",
        cmdline: "powershell.exe -nop -enc SQBF",
        user: "NORTHWIND\\m.okafor",
        sha256: "53da",
      })
    ).toEqual({
      type: "exec",
      process: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      parent: "C:\\Program Files\\Microsoft Office\\root\\Office16\\OUTLOOK.EXE",
      commandLine: "powershell.exe -nop -enc SQBF",
      user: "NORTHWIND\\m.okafor",
      sha256: "53da",
      target: null,
    });
  });
  it("names what a connection, a lookup and a rename acted on", () => {
    expect(eventSummary({ type: "connect", meta: { comm: "curl" }, daddr: "203.0.113.7", dport: 443 })).toMatchObject({ process: "curl", target: "203.0.113.7:443" });
    expect(eventSummary({ type: "dns_query", query: "evil.example" }).target).toBe("evil.example");
    expect(eventSummary({ type: "file_rename", old_path: "/a", new_path: "/a.locked" }).target).toBe("/a.locked");
  });
  it("leaves out a field of the wrong type, and survives an event that is not an object", () => {
    expect(eventSummary({ type: "exec", image_path: 7, cmdline: " " })).toMatchObject({ process: null, commandLine: null });
    expect(eventSummary(null)).toEqual({ type: "event", process: null, parent: null, commandLine: null, user: null, sha256: null, target: null });
  });
});
