// Unit tests (`pnpm test`, also part of `pnpm check`): plain modules in a browser-like DOM.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Other checks and worktrees share this machine. Keep one test worker per run.
    pool: "threads",
    maxWorkers: 1,
    environment: "happy-dom",
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
  },
});
