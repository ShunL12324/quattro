import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["{app,kit,contract}/**/*.test.{ts,tsx,mjs}"], environment: "happy-dom" },
});
