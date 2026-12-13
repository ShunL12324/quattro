// Stylelint: the standard config, plus quattro/design-tokens (scripts/stylelint-design-tokens.mjs),
// which keeps every stylesheet on design/'s values, and quattro/press-color-only
// (scripts/stylelint-press.mjs): a pressed control only changes colour.
export default {
  extends: ["stylelint-config-standard"],
  plugins: ["./scripts/stylelint-design-tokens.mjs", "./scripts/stylelint-press.mjs"],
  rules: {
    "quattro/design-tokens": true,
    "quattro/press-color-only": true,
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
};
