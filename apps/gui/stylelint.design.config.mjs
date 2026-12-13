// Stylelint for design/css (the kit and the handbook), run by `pnpm check`: only the rules the app
// and the design share as product rules, not the app's formatting or token rules.
export default {
  plugins: ["./scripts/stylelint-press.mjs"],
  rules: { "quattro/press-color-only": true },
};
