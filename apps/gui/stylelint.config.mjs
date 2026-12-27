// Stylelint: the standard config, plus quattro/design-tokens (scripts/stylelint-design-tokens.mjs),
// which keeps every stylesheet on design/'s values, and quattro/press-color-only
// (scripts/stylelint-press.mjs): a pressed control only changes colour, and quattro/surface-roles
// (scripts/stylelint-surface-roles.mjs): surfaces, lines, shadows and corners are role tokens.
export default {
  extends: ["stylelint-config-standard"],
  // Every inline disable must explain why and stay in use; stale disables fail immediately.
  reportNeedlessDisables: true,
  reportInvalidScopeDisables: true,
  reportDescriptionlessDisables: true,
  plugins: [
    "./scripts/stylelint-design-tokens.mjs",
    "./scripts/stylelint-press.mjs",
    "./scripts/stylelint-surface-roles.mjs",
  ],
  rules: {
    "quattro/design-tokens": true,
    "quattro/press-color-only": true,
    "quattro/surface-roles": true,
    // Catch duplicate rules/properties and overly specific or deeply nested selectors.
    "no-duplicate-selectors": true,
    "declaration-block-no-duplicate-properties": [true, { ignore: ["consecutive-duplicates-with-different-values"] }],
    "max-nesting-depth": 3,
    "selector-max-compound-selectors": 4,
    // Avoid `!important` and ID selectors in app stylesheets (except documented mount/reset lines).
    "declaration-no-important": true,
    "selector-max-id": 0,
    "selector-class-pattern": null,
    "custom-property-pattern": null,
    "keyframes-name-pattern": null,
    "no-descending-specificity": null,
    "font-family-name-quotes": null,
    "selector-not-notation": null,
    "media-feature-range-notation": null,
    "color-hex-length": null,
    "alpha-value-notation": null,
    "value-keyword-case": null,
    "import-notation": null,
  },
  // Temporary baseline until #1380 adds line-level disables with reasons on base.css:98 (#root)
  // and base.css:120 (theme-swap transition suppression).
  overrides: [
    {
      files: ["src/styles/base.css"],
      rules: {
        "declaration-no-important": null,
        "selector-max-id": null,
      },
    },
  ],
};
