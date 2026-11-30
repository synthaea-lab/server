import { describe, expect, it } from "vitest";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";

describe("isSignInRedirect", () => {
  it("recognises a fetch that ended on the sign-in page", () => {
    expect(isSignInRedirect({ redirected: true, url: "https://console.example.com/login" })).toBe(true);
    expect(isSignInRedirect({ redirected: true, url: "https://console.example.com/login/" })).toBe(true);
    expect(isSignInRedirect({ redirected: true, url: "/login?next=%2Fconsole" })).toBe(true);
    expect(isSignInRedirect({ redirected: true, url: "https://edr.example/login?next=/console/hunts" })).toBe(true);
  });
  it("does not take another redirect, or a plain answer, for an ended session", () => {
    expect(isSignInRedirect({ redirected: false, url: "https://console.example.com/login" })).toBe(false);
    expect(isSignInRedirect({ redirected: true, url: "https://console.example.com/api/notify/channels" })).toBe(false);
    expect(isSignInRedirect({ redirected: true, url: "https://console.example.com/login-help" })).toBe(false);
    expect(isSignInRedirect({ redirected: true, url: "" })).toBe(false);
  });
  it("tells the user to sign in again and retry", () => {
    expect(SESSION_ENDED_MESSAGE).toMatch(/session has ended.*sign in again/i);
  });
});
