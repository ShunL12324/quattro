// Stylelint rule `quattro/surface-roles`: a component draws its backgrounds, border lines, shadows and corners
// with the role tokens at the end of design/css/tokens.css (--surface-card, --edge-field, --divider-row,
// --depth-menu, --r-row …), never with a colour, a length or the palette behind them. So the look changes in
// that one file. A drawing that is no surface (a spinner, a slider's track) says so where it stands:
// /* stylelint-disable-next-line quattro/surface-roles -- why */
import stylelint from "stylelint";

import { CORNERS, RETIRED } from "./design-names.mjs";

const {
  createPlugin,
  utils: { report, ruleMessages },
} = stylelint;

const ruleName = "quattro/surface-roles";
const messages = ruleMessages(ruleName, {
  rejected: (part, prop, use) => `${part} in "${prop}" has no role: use ${use}`,
});

const PLAIN = ["0", "none", "inherit", "transparent", "currentcolor"];
/** The palette's names that begin like a role's. */
const PALETTE = /^--surface-(lift|low|base|main|panel|raised|float|frame|canvas)$/;

// A retired corner passes here: quattro/design-tokens names what took its place.
const corner = { test: (name) => CORNERS.includes(name) || RETIRED.has(name) };

const KINDS = [
  {
    props: /^background(-color)?$/,
    roles: /^--(surface|dot|line-(divider|guide|grip)|photo|media)(-|$)/,
    use: "a surface (--surface-*), a mark (--dot-*) or a line (--line-divider, --line-guide, --line-grip)",
  },
  { props: /^box-shadow$/, roles: /^--(edge|cut|depth)-/, use: "an edge (--edge-*, --cut-*) or a depth (--depth-*)" },
  {
    props: /^border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?$/,
    roles: /^--divider-/,
    use: "a divider (--divider-*)",
  },
  {
    props: /^border(-[a-z]+)*-radius$/,
    roles: corner,
    plain: ["50%", "100%"],
    use: `one of the corners (${CORNERS.join(", ")})`,
  },
  { props: /^outline$/, roles: /^--(focus-ring|divider-)/, use: "--focus-ring" },
];

/** A value's parts at its top level: `a, b c` is three, `var(--x, 1px)` one. */
const partsOf = (value) => value.match(/(?:[^\s,()]|\((?:[^()]|\([^()]*\))*\))+/g) ?? [];

const forced = (decl) => {
  for (let n = decl.parent; n; n = n.parent) if (n.type === "atrule" && /forced-colors/.test(n.params)) return true;
  return false;
};

const rule = (enabled) => (root, result) => {
  if (!enabled) return;
  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    const kind = KINDS.find((k) => k.props.test(prop));
    if (!kind || forced(decl)) return;
    for (const part of partsOf(decl.value)) {
      const name = /^var\(\s*(--[\w-]+)\s*\)$/.exec(part)?.[1];
      if (
        name
          ? kind.roles.test(name) && !PALETTE.test(name)
          : [...PLAIN, ...(kind.plain ?? [])].includes(part.toLowerCase())
      )
        continue;
      report({ ruleName, result, node: decl, word: part, message: messages.rejected(part, prop, kind.use) });
      return;
    }
  });
};

rule.ruleName = ruleName;
rule.messages = messages;

export default createPlugin(ruleName, rule);
