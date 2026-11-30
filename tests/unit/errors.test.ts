import { describe, expect, it } from "vitest";
import { errorMessage, isErrnoException, isFileNotFound } from "@/lib/errors";

/** A Node system error as `readFile`/`readdir`/`unlink` reject with one. */
function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: no such file`), { code });
}

describe("isErrnoException", () => {
  it("recognises an Error carrying a string code", () => {
    expect(isErrnoException(errnoError("EACCES"))).toBe(true);
  });

  it("rejects a plain error, and a non-error that happens to carry a code", () => {
    expect(isErrnoException(new Error("plain"))).toBe(false);
    expect(isErrnoException({ code: "ENOENT" })).toBe(false);
    expect(isErrnoException(null)).toBe(false);
  });
});

describe("isFileNotFound", () => {
  it("is true only for ENOENT", () => {
    expect(isFileNotFound(errnoError("ENOENT"))).toBe(true);
    expect(isFileNotFound(errnoError("EACCES"))).toBe(false);
    expect(isFileNotFound(new Error("ENOENT in the message only"))).toBe(false);
  });
});

describe("errorMessage", () => {
  it("reads an Error's message, and stringifies anything else", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("just a string")).toBe("just a string");
    expect(errorMessage(undefined)).toBe("undefined");
  });
});
