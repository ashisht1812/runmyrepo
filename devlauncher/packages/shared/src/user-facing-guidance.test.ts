import { describe, expect, it } from "vitest";
import {
  enrichGenericUnknownError,
  RUNMYREPO_NOT_AT_FAULT,
  simplifyErrorForDisplay,
} from "./user-facing-guidance.js";

describe("simplifyErrorForDisplay", () => {
  it("uses the first paragraph as headline and the rest as details", () => {
    const enriched = enrichGenericUnknownError("npm ERR! ENOENT something");
    const { headline, details } = simplifyErrorForDisplay(enriched);
    expect(headline).toBe("npm ERR! ENOENT something");
    expect(details).toContain("What to try:");
    expect(details).toContain(RUNMYREPO_NOT_AT_FAULT);
  });

  it("truncates long headlines and keeps the full text in details", () => {
    const long = "x".repeat(400);
    const { headline, details } = simplifyErrorForDisplay(long);
    expect(headline.length).toBe(161); // 160 chars + ellipsis
    expect(headline.endsWith("…")).toBe(true);
    expect(details).toBe(long);
  });

  it("strips markdown bold and backticks", () => {
    const { headline } = simplifyErrorForDisplay("**Logs** show `EADDRINUSE`");
    expect(headline).toBe("Logs show EADDRINUSE");
  });

  it("collapses a multi-line first paragraph into one line", () => {
    const { headline, details } = simplifyErrorForDisplay(
      "line one\nline two\n\nrest",
    );
    expect(headline).toBe("line one line two");
    expect(details).toBe("rest");
  });

  it("handles empty input", () => {
    expect(simplifyErrorForDisplay("")).toEqual({ headline: "", details: "" });
  });
});
