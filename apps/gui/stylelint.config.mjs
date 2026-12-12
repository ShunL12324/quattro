// Stylelint: the standard config, plus quattro/design-tokens (scripts/stylelint-design-tokens.mjs),
// which keeps every stylesheet on design/'s values.
export default {
  extends: ["stylelint-config-standard"],
  plugins: ["./scripts/stylelint-design-tokens.mjs"],
  rules: {
    "quattro/design-tokens": true,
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
