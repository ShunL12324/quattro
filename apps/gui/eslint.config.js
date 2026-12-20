// ESLint (flat config): TypeScript + React hooks + fast-refresh rules, sorted imports.
// Formatting is Prettier's job (eslint-config-prettier turns off the conflicting rules).
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import reactHooks from "eslint-plugin-react-hooks";
import { reactRefresh } from "eslint-plugin-react-refresh";
import simpleImportSort from "eslint-plugin-simple-import-sort";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

import noNativeTitle from "./scripts/eslint-no-native-title.mjs";

export default defineConfig(
  globalIgnores(["dist", "src-tauri"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat["recommended-latest"],
      reactRefresh.configs.vite(),
    ],
    languageOptions: { ecmaVersion: 2022, globals: globals.browser },
    plugins: { "simple-import-sort": simpleImportSort, quattro: { rules: { "no-native-title": noNativeTitle } } },
    rules: {
      "simple-import-sort/imports": "error",
      "simple-import-sort/exports": "error",
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "quattro/no-native-title": "error",
    },
  },
  prettier,
);
