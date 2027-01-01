// Shared ESLint rules for `.mjs` and `.js` scripts across the repository:
// - `apps/gui/scripts/**` and `apps/gui/*.{js,mjs}` (imported by `apps/gui/eslint.config.js`)
// - repo-root `scripts/**` and `ux/**` (run directly with `--config apps/gui/eslint.scripts.config.mjs`)
import js from "@eslint/js";
import comments from "@eslint-community/eslint-plugin-eslint-comments";
import { defineConfig } from "eslint/config";
import prettier from "eslint-config-prettier";
import simpleImportSort from "eslint-plugin-simple-import-sort";
import globals from "globals";

const commentHygieneRules = {
  "@eslint-community/eslint-comments/require-description": "error",
  "@eslint-community/eslint-comments/no-unlimited-disable": "error",
  "@eslint-community/eslint-comments/no-duplicate-disable": "error",
  "@eslint-community/eslint-comments/no-unused-enable": "error",
};

export const coreQualityRules = {
  "simple-import-sort/imports": "error",
  "simple-import-sort/exports": "error",
  eqeqeq: ["error", "always", { null: "ignore" }],
  "no-var": "error",
  "prefer-const": "error",
  "object-shorthand": ["error", "always"],
  "no-promise-executor-return": "error",
  "require-atomic-updates": "error",
  "no-unmodified-loop-condition": "error",
  "no-self-compare": "error",
  "no-template-curly-in-string": "error",
  "no-unreachable-loop": "error",
  "array-callback-return": "error",
  ...commentHygieneRules,
};

// Playwright/browser-driving scripts run `page.evaluate(...)` callbacks that reference DOM globals.
const BROWSER_EVAL_SCRIPTS = [
  "**/installer-art.mjs",
  "**/layout/*.mjs",
  "**/look/*.mjs",
  "**/portraits.mjs",
  "scripts/many.mjs",
  "scripts/requests.mjs",
  "scripts/threads.mjs",
  "ux/env.mjs",
];

// Classic browser IIFEs injected directly into a page (`addScriptTag` / `addInitScript`).
const BROWSER_IIFE_SCRIPTS = ["**/layout/checks.js", "**/layout/lines.js", "**/look/standin.js"];

export const scriptConfigs = [
  {
    files: ["**/*.{mjs,js}"],
    ignores: BROWSER_IIFE_SCRIPTS,
    extends: [js.configs.recommended],
    linterOptions: {
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs: "error",
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: globals.node,
    },
    plugins: {
      "simple-import-sort": simpleImportSort,
      "@eslint-community/eslint-comments": comments,
    },
    rules: {
      ...coreQualityRules,
      "no-throw-literal": "error",
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: BROWSER_EVAL_SCRIPTS,
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    // `installer/art.html` loads `design/js/lib/logo.js`, exposing global `QLogo` inside `page.evaluate`.
    files: ["**/installer-art.mjs"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, QLogo: "readonly" },
    },
  },
  {
    files: BROWSER_IIFE_SCRIPTS,
    extends: [js.configs.recommended],
    linterOptions: {
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs: "error",
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: globals.browser,
    },
    plugins: {
      "@eslint-community/eslint-comments": comments,
    },
    rules: {
      ...commentHygieneRules,
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
      "no-throw-literal": "error",
      "no-self-compare": "error",
      "no-unreachable-loop": "error",
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
];

export default defineConfig(...scriptConfigs, prettier);
