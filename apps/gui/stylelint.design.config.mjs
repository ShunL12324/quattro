// Stylelint for design/css (the kit and the handbook), run by `pnpm check`: only the rules the app
// and the design share as product rules, not the app's formatting or token rules.
export default {
  plugins: ["./scripts/stylelint-press.mjs"],
  rules: {
    "quattro/press-color-only": true,
    // On these the browser asks `:has()` again for every row that comes into a chat, and restyles
    // the whole window (#card-1101): let the app set a class or an attribute.
    "selector-disallowed-list": ["/\\.(desktop|seg)[^\\s>]*:has\\(/"],
  },
  // the handbook's own pages, not in the app
  overrides: [{ files: ["**/examples.css"], rules: { "selector-disallowed-list": null } }],
};
