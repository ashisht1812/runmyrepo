import { describe, expect, it } from "vitest";
import {
  hasDevServerSignal,
  isReadmeRunCommand,
  rankReadmeRunCommandLines,
  readmeLineMatchesRunPattern,
  stripShellPrompt,
  readmeSectionHeadingProximityScore,
  extractReadmePortsFromText,
} from "./readme-run-command.js";

describe("isReadmeRunCommand", () => {
  it("rejects install / venv setup lines", () => {
    expect(isReadmeRunCommand("npm install")).toBe(false);
    expect(isReadmeRunCommand("python -m venv .venv")).toBe(false);
    expect(isReadmeRunCommand("go mod download")).toBe(false);
  });

  it("accepts typical dev servers", () => {
    expect(isReadmeRunCommand("npm run dev")).toBe(true);
    expect(isReadmeRunCommand("python execution/app.py")).toBe(true);
    expect(isReadmeRunCommand("bundle exec rails s")).toBe(true);
  });

  it("rejects README noise and non-run commands", () => {
    expect(isReadmeRunCommand("});")).toBe(false);
    expect(isReadmeRunCommand("// Start server")).toBe(false);
    expect(isReadmeRunCommand("extern crate foo")).toBe(false);
    expect(isReadmeRunCommand("1 - 18")).toBe(false);
    expect(isReadmeRunCommand("3. Start the development server:")).toBe(false);
    expect(isReadmeRunCommand("If you are using Maven, you can start the application on the command-line as follows:")).toBe(false);
    expect(isReadmeRunCommand(".flex-start {")).toBe(false);
    expect(isReadmeRunCommand("| Starts local dev server at |")).toBe(false);
    expect(isReadmeRunCommand("supabase start")).toBe(false);
    expect(isReadmeRunCommand("NEXTAUTH_URL=http://localhost:3000")).toBe(
      false,
    );
    expect(isReadmeRunCommand("npm run build")).toBe(false);
    expect(isReadmeRunCommand("npm run setup")).toBe(false);
    expect(isReadmeRunCommand("go get -u github.com/go-chi/chi/v5")).toBe(
      false,
    );
  });

  it("rejects shell control syntax in README-derived run commands", () => {
    expect(isReadmeRunCommand("npm run dev && calc")).toBe(false);
    expect(isReadmeRunCommand("npm run dev; calc")).toBe(false);
    expect(isReadmeRunCommand("npm run dev | tee out.log")).toBe(false);
    expect(isReadmeRunCommand("cd apps/web && npm run dev")).toBe(true);
    expect(isReadmeRunCommand("cd apps/web && npm run dev && calc")).toBe(
      false,
    );
  });
});

describe("hasDevServerSignal", () => {
  it("is true for dev servers, false for npm run build", () => {
    expect(hasDevServerSignal("npm run dev")).toBe(true);
    expect(hasDevServerSignal("astro dev")).toBe(true);
    expect(hasDevServerSignal("npm run build")).toBe(false);
    expect(hasDevServerSignal("npm run validate")).toBe(false);
  });
});

describe("stripShellPrompt", () => {
  it("removes leading $ > % # prompts", () => {
    expect(stripShellPrompt("$ python app.py")).toBe("python app.py");
    expect(stripShellPrompt("> npm run dev")).toBe("npm run dev");
  });
});

describe("readmeSectionHeadingProximityScore", () => {
  it("scores run headings above install headings", () => {
    expect(readmeSectionHeadingProximityScore("## Run the app")).toBeGreaterThan(
      readmeSectionHeadingProximityScore("## Installation"),
    );
    expect(readmeSectionHeadingProximityScore("## Contributing")).toBeLessThan(
      0,
    );
  });
});

describe("extractReadmePortsFromText", () => {
  it("finds port in prose URLs", () => {
    expect(extractReadmePortsFromText("Open http://localhost:5055")).toBe(5055);
  });
});

describe("rankReadmeRunCommandLines", () => {
  it("prefers run-section and pattern-matched parseable commands", () => {
    const ranked = rankReadmeRunCommandLines(
      [
        { line: "npm install", fromRunSection: true },
        { line: "python execution/app.py", fromRunSection: true },
        { line: "npm run dev", fromRunSection: false },
      ],
      {
        readmePort: 5000,
        parseableChecker: () => true,
      },
    );
    expect(ranked[0]).toContain("python execution/app.py");
  });

  it("applies section proximity when provided", () => {
    const ranked = rankReadmeRunCommandLines(
      [
        {
          line: "flask run --port 4000",
          fromRunSection: false,
          sectionProximityScore: 40,
        },
        {
          line: "python execution/app.py",
          fromRunSection: true,
          sectionProximityScore: 100,
        },
      ],
      { parseableChecker: () => true },
    );
    expect(ranked[0]).toContain("python execution/app.py");
  });

  it("ranks README port hints higher when scores tie", () => {
    const ranked = rankReadmeRunCommandLines(
      [
        { line: "flask run --port 8080", fromRunSection: true },
        { line: "python -m flask run", fromRunSection: true },
      ],
      {
        readmePort: 8080,
        parseableChecker: () => true,
      },
    );
    expect(ranked[0]).toContain("8080");
  });

  it("filters prose and keeps real commands ahead of README instruction text", () => {
    const ranked = rankReadmeRunCommandLines(
      [
        { line: "3. Start the development server:", fromRunSection: true },
        { line: "If you are using Maven, you can start the application on the command-line as follows:", fromRunSection: true },
        { line: "pnpm dev", fromRunSection: true },
      ],
      {
        parseableChecker: () => true,
      },
    );
    expect(ranked).toEqual(["pnpm dev"]);
  });
});

describe("readmeLineMatchesRunPattern", () => {
  it("matches flask and python app entrypoints", () => {
    expect(readmeLineMatchesRunPattern("python execution/app.py")).toBe(true);
    expect(readmeLineMatchesRunPattern("flask run --debug")).toBe(true);
  });
});
