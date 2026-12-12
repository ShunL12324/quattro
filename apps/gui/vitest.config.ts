// Unit tests (`pnpm test`, also part of `pnpm check`): plain modules in a browser-like DOM.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"],
  },
});
