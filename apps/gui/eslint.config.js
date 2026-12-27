// ESLint (flat config): type-checked TypeScript, React, accessibility, import architecture,
// suppression hygiene, coding style, and `.mjs`/`.js` scripts.
// Formatting is Prettier's job (`eslint-config-prettier` turns off conflicting rules last).
//
// Set `QUATTRO_LINT_FAST=1` (used by `pnpm check --quick`) to skip only the slow TypeScript
// `projectService` rules while keeping all syntax, React, a11y, border, cycle and script checks.
import js from "@eslint/js";
import comments from "@eslint-community/eslint-plugin-eslint-comments";
import eslintReact from "@eslint-react/eslint-plugin";
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier";
import jsxA11y from "eslint-plugin-jsx-a11y-x";
import reactHooks from "eslint-plugin-react-hooks";
import { reactRefresh } from "eslint-plugin-react-refresh";
import simpleImportSort from "eslint-plugin-simple-import-sort";
import globals from "globals";
import tseslint from "typescript-eslint";

import { coreQualityRules, scriptConfigs } from "./eslint.scripts.config.mjs";
import layerBorders from "./scripts/eslint-layer-borders.mjs";
import noImportCycle from "./scripts/eslint-no-import-cycle.mjs";
import noNativeTitle from "./scripts/eslint-no-native-title.mjs";

const fast = process.env.QUATTRO_LINT_FAST === "1";

const quattroPlugin = {
  rules: {
    "no-native-title": noNativeTitle,
    "layer-borders": layerBorders,
    "no-import-cycle": noImportCycle,
  },
};

const typedRules = fast
  ? {
      "no-throw-literal": "error",
    }
  : {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-base-to-string": "error",
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-redundant-type-constituents": "error",
      "@typescript-eslint/no-invalid-void-type": "error",
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      "@typescript-eslint/no-unnecessary-type-conversion": "error",
      "@typescript-eslint/no-meaningless-void-operator": "error",
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true, allowBoolean: true }],
      "@typescript-eslint/require-await": "error",
      "@eslint-react/no-leaked-conditional-rendering": "error",
    };

export default defineConfig(
  globalIgnores(["dist", "src-tauri", "layout-report"]),

  // ---------------------------------------------------------------- App source (`src/**/*.{ts,tsx}`)
  {
    files: ["src/**/*.{ts,tsx}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat["recommended-latest"],
      reactRefresh.configs.vite(),
      eslintReact.configs[fast ? "recommended" : "recommended-type-checked"],
      jsxA11y.configs.recommended,
    ],
    linterOptions: {
      // Fast mode omits type-checked rules, so valid inline disables for them would look unused.
      reportUnusedDisableDirectives: fast ? "off" : "error",
      reportUnusedInlineConfigs: "error",
    },
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
      ...(fast
        ? {}
        : {
            parserOptions: {
              projectService: true,
              tsconfigRootDir: import.meta.dirname,
            },
          }),
    },
    plugins: {
      "simple-import-sort": simpleImportSort,
      "@eslint-community/eslint-comments": comments,
      quattro: quattroPlugin,
    },
    rules: {
      ...coreQualityRules,
      ...typedRules,

      // TypeScript style: one way to write type imports, object shapes, and unused names
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/consistent-type-definitions": ["error", "interface"],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],

      // React rules complementing `react-hooks` v7 without duplicating it
      "@eslint-react/error-boundaries": "off",
      "@eslint-react/exhaustive-deps": "off",
      "@eslint-react/purity": "off",
      "@eslint-react/rules-of-hooks": "off",
      "@eslint-react/set-state-in-effect": "off",
      "@eslint-react/set-state-in-render": "off",
      "@eslint-react/static-components": "off",
      "@eslint-react/unsupported-syntax": "off",
      "@eslint-react/use-memo": "off",
      "@eslint-react/no-use-context": "off", // `useContext` is clear and standard across the app
      "@eslint-react/naming-convention-ref-name": "off", // short ref names (`el`, `host`, `list`) are idiomatic here
      "@eslint-react/dom-no-missing-button-type": "error",
      "@eslint-react/dom-no-dangerously-set-innerhtml": "error",
      "@eslint-react/dom-no-flush-sync": "error",
      "@eslint-react/no-array-index-key": "error",
      "@eslint-react/no-unstable-default-props": "error",
      "@eslint-react/no-unstable-context-value": "error",
      "@eslint-react/jsx-no-useless-fragment": "error",
      "@eslint-react/no-context-provider": "error",
      "@eslint-react/no-class-component": "error",
      "@eslint-react/no-children-to-array": "error",
      "@eslint-react/use-state": "error",
      "@eslint-react/naming-convention-context-name": "error",
      "@eslint-react/naming-convention-id-name": "error",

      // Accessibility exclusions with reasons
      "jsx-a11y-x/no-autofocus": "off", // desktop dialogs and command palette intentionally auto-focus
      "jsx-a11y-x/role-supports-aria-props": "off", // false positive on ARIA 1.3 global `aria-description` used by ui/tooltip.ts
      "jsx-a11y-x/media-has-caption": "off", // chat screen-recording clips have no caption tracks

      // Coding style: keep files, functions, nesting, and signatures bounded; no stray console.log
      "no-console": ["error", { allow: ["warn", "error"] }],
      "max-lines": ["error", { max: 600, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 150, skipBlankLines: true, skipComments: true }],
      complexity: ["error", 25],
      "max-depth": ["error", 5],
      "max-params": ["error", 6],

      // Quattro product and architecture rules
      "quattro/no-native-title": "error",
      "quattro/layer-borders": "error",
      "quattro/no-import-cycle": "error",
    },
  },

  // Auto-generated from locale JSON by `scripts/check-i18n.mjs --write-types`.
  {
    files: ["src/i18n/resources.d.ts"],
    rules: {
      "max-lines": "off",
    },
  },

  // ---------------------------------------------------------------- Tests (`src/**/*.test.{ts,tsx}`)
  {
    files: ["src/**/*.test.{ts,tsx}"],
    rules: {
      // Async mock helpers frequently return plain values without awaiting.
      ...(fast ? {} : { "@typescript-eslint/require-await": "off" }),
      // Test suites and fixtures are naturally long and nested inside describe/it blocks.
      "max-lines": "off",
      "max-lines-per-function": "off",
      complexity: "off",
      "max-depth": "off",
      "max-params": "off",
      "no-console": "off",
    },
  },

  // ---------------------------------------------------------------- Root TS config files (`*.config.ts`)
  {
    files: ["*.config.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    linterOptions: {
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs: "error",
    },
    languageOptions: { ecmaVersion: 2022, globals: globals.node },
    plugins: {
      "simple-import-sort": simpleImportSort,
      "@eslint-community/eslint-comments": comments,
    },
    rules: {
      ...coreQualityRules,
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },

  // ---------------------------------------------------------------- `.mjs` and `.js` scripts in apps/gui
  ...scriptConfigs,

  prettier,
);
