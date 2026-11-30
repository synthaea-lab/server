import { describe, expect, it } from "vitest";
import { signInRefusalMessage, WRONG_CREDENTIALS_MESSAGE } from "@/lib/access/sign-in-message";

describe("signInRefusalMessage", () => {
  it("says the credentials are wrong only when they are", () => {
    expect(signInRefusalMessage(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" })).toBe(WRONG_CREDENTIALS_MESSAGE);
    expect(signInRefusalMessage(401, null)).toBe(WRONG_CREDENTIALS_MESSAGE);
  });
  // An operator on a VPN address was told the password was wrong while the origin was refused.
  it("tells a refused origin apart, and names the setting that admits it", () => {
    const message = signInRefusalMessage(403, { code: "INVALID_ORIGIN", message: "Invalid origin" });
    expect(message).not.toBe(WRONG_CREDENTIALS_MESSAGE);
    expect(message).toContain("AUTH_TRUSTED_ORIGINS");
  });
  it("passes on any other refusal with its status and the server's own words", () => {
    expect(signInRefusalMessage(429, { code: "TOO_MANY_REQUESTS", message: "Too many requests" })).toBe(
      "The server refused the sign-in (status 429): Too many requests."
    );
    expect(signInRefusalMessage(500, "oops")).toBe("The server refused the sign-in (status 500).");
    expect(signInRefusalMessage(403, { code: "constructor" })).toBe("The server refused the sign-in (status 403).");
  });
});
