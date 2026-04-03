/**
 * Secondary Electron main entry: run real-repo matrix (see auto-test.ts), then exit.
 * Usage: `pnpm run auto-test` from apps/desktop (after build).
 */
import { app } from "electron";
import { runAutoTestReal } from "./auto-test.js";

void runAutoTestReal()
  .then(() => {
    app.quit();
  })
  .catch((err) => {
    console.error("[auto-test-launcher]", err);
    app.exit(1);
  });
