// Stylelint for design/css (the kit and the handbook), run by `pnpm check`: only the rules the app
// and the design share as product rules and bug catchers, not the app's formatting or token rules.
export default {
  reportNeedlessDisables: true,
  reportInvalidScopeDisables: true,
  reportDescriptionlessDisables: true,
  plugins: ["./scripts/stylelint-press.mjs", "./scripts/stylelint-surface-roles.mjs"],
  rules: {
    "quattro/press-color-only": true,
    "quattro/surface-roles": true,
    "declaration-block-no-duplicate-properties": [true, { ignore: ["consecutive-duplicates-with-different-values"] }],
    "max-nesting-depth": 3,
    // On these the browser asks `:has()` again for every row that comes into a chat, and restyles
    // the whole window (#card-1101): let the app set a class or an attribute.
    "selector-disallowed-list": ["/\\.(desktop|seg)[^\\s>]*:has\\(/"],
  },
  // the handbook's own pages, not in the app
  overrides: [
    { files: ["**/examples.css"], rules: { "selector-disallowed-list": null } },
    { files: ["**/{doc,examples,inspect}.css"], rules: { "quattro/surface-roles": null } },
  ],
};
