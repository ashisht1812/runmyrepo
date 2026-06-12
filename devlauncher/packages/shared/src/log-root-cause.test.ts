import { describe, expect, it } from "vitest";
import { detectRootCause } from "./log-root-cause.js";

describe("detectRootCause", () => {
  it("detects HPM proxy ECONNREFUSED to upstream (e.g. Cal.com api-proxy)", () => {
    const tail = `[HPM] Error occurred while proxying request 127.0.0.1:3005/ to http://localhost:3003/ [ECONNREFUSED]`;
    const h = detectRootCause(tail);
    expect(h).not.toBeNull();
    expect(h!.headline).toContain("Proxy");
    expect(h!.suggestion.toLowerCase()).toMatch(/monorepo|readme|yarn/i);
  });

  it("detects Postgres from ECONNREFUSED on 5432", () => {
    const h = detectRootCause("Error: connect ECONNREFUSED 127.0.0.1:5432");
    expect(h?.service).toBe("PostgreSQL");
  });

  it("returns null for empty tail", () => {
    expect(detectRootCause("")).toBeNull();
  });

  it("detects missing uvicorn (ModuleNotFoundError with traceback)", () => {
    const tail = `Traceback (most recent call last):
  File "main.py", line 1, in <module>
    import uvicorn
ModuleNotFoundError: No module named 'uvicorn'`;
    const h = detectRootCause(tail);
    expect(h).not.toBeNull();
    expect(h!.category).toBe("module");
    expect(h!.headline.toLowerCase()).toContain("uvicorn");
    expect(h!.suggestion.toLowerCase()).toMatch(/venv|requirements|pip/i);
  });

  it("detects missing Python package without full traceback when uvicorn appears", () => {
    const tail = `Error: No module named 'fastapi'`;
    const h = detectRootCause(`uvicorn main:app\n${tail}`);
    expect(h).not.toBeNull();
    expect(h!.headline.toLowerCase()).toContain("fastapi");
  });

  it("detects Python address already in use", () => {
    const tail = `Traceback (most recent call last):
OSError: [Errno 10048] error while attempting to bind on address ('0.0.0.0', 8000): only one usage of each socket address`;
    const h = detectRootCause(tail);
    expect(h).not.toBeNull();
    expect(h!.category).toBe("port");
    expect(h!.headline.toLowerCase()).toContain("port");
  });
});
