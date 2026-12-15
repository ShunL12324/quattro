// Stylelint rule `quattro/design-tokens`: the app draws with the design system's values
// (design/ is the source, lib design-is-source). In the governed properties a value is either a
// token from design/css/tokens.css or a literal the design's own component CSS uses for that kind
// of property; anything else is drift, and fails the check. Legacy alias names (the
// retired styles/legacy-tokens.css) and var() names nobody defines fail too. A need design/ has no value for goes to stella, not here.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import stylelint from "stylelint";

const {
  createPlugin,
  utils: { report, ruleMessages },
} = stylelint;

const ruleName = "quattro/design-tokens";
const messages = ruleMessages(ruleName, {
  rejected: (prop, raw, use) => `${raw} in "${prop}" is not a design value: use ${use}`,
  legacy: (name, use) => `${name} is a legacy alias: use ${use}`,
  unknown: (name) => `${name} is neither a design token nor a custom property the app sets`,
});

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "src");
const designCss = join(here, "..", "..", "..", "design", "css");
// The design's component stylesheets: everything design/css/kit.css imports, except the tokens.
const read = (path) => readFileSync(path, "utf8");
const DESIGN_SHEETS = [...read(join(designCss, "kit.css")).matchAll(/@import\s+"\.\/([\w-]+)\.css"/g)]
  .map((m) => m[1])
  .filter((s) => s !== "tokens");

const definedIn = (text) => [...text.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]);
const declsIn = (text) => [...text.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:\s*([^;{}]+)/g)].map((m) => [m[1], m[2]]);

// design tokens, and custom properties the kit's component sheets define for their own parts
const tokens = new Set(
  ["tokens", ...DESIGN_SHEETS].flatMap((sheet) => definedIn(read(join(designCss, `${sheet}.css`)))),
);
// Legacy alias names (styles/legacy-tokens.css is gone since #card-225): a use names its replacement.
const legacy = new Map([
  ["--lh-xs", "--meta's 18px line"],
  ["--weight-semibold", "600"],
]);
// Custom properties the app sets itself: in its stylesheets, or inline from components.
const local = new Set();
for (const f of readdirSync(src, { recursive: true, encoding: "utf8" })) {
  if (!/\.(css|tsx?)$/.test(f)) continue;
  const text = read(join(src, f));
  if (f.endsWith(".css")) definedIn(text).forEach((n) => local.add(n));
  else for (const m of text.matchAll(/["'](--[\w-]+)["']/g)) local.add(m[1]);
}

/** The value with every var(…) (nested parentheses included) replaced by a placeholder. */
function withoutVars(value) {
  let out = "";
  for (let i = 0; i < value.length;) {
    if (!value.startsWith("var(", i)) {
      out += value[i++];
      continue;
    }
    let depth = 0;
    let j = i + 3;
    for (; j < value.length; j++) {
      if (value[j] === "(") depth++;
      else if (value[j] === ")" && --depth === 0) break;
    }
    out += "V";
    i = j + 1;
  }
  return out;
}

const norm = (literal) => literal.toLowerCase().replace(/\s+/g, "");

const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab)\([^)]*\)|\b(?:white|black)\b/gi;
const LENGTH = /(?<![\w.#-])-?\d*\.?\d+(?:px|rem|em)\b/g;
const NUMBER = /(?<![\w.#-])-?\d*\.?\d+(?:px|rem|em|%)?(?![\w%])/g;
const TIME = /(?<![\w.-])\d*\.?\d+m?s\b/g;
const EASING = /\b(?:cubic-bezier|steps)\([^)]*\)|\b(?:ease|ease-in|ease-out|ease-in-out)\b/g;

// The type scale's default sizes as literals (11px, 12px, …): resolved from --ui-size / --chat-size.
const tokensCss = read(join(designCss, "tokens.css"));
const baseSizes = Object.fromEntries(
  [...tokensCss.matchAll(/--(ui|chat)-size:\s*(\d+)px/g)].map((m) => [`--${m[1]}-size`, Number(m[2])]),
);
const TEXT_SIZES = [
  ...new Set(
    [...tokensCss.matchAll(/--text-[\w-]+:\s*([^;]+);/g)]
      .map((m) => m[1].trim())
      .map((val) => {
        const lit = /^(\d+)px$/.exec(val);
        if (lit) return `${lit[1]}px`;
        const ref = /^var\((--(ui|chat)-size)\)$/.exec(val);
        if (ref && baseSizes[ref[1]] !== undefined) return `${baseSizes[ref[1]]}px`;
        const calc = /^calc\(var\((--(ui|chat)-size)\)\s*([+-])\s*(\d+)px\)$/.exec(val);
        if (calc && baseSizes[calc[1]] !== undefined) {
          const n = baseSizes[calc[1]] + (calc[3] === "+" ? 1 : -1) * Number(calc[4]);
          return `${n}px`;
        }
        return null;
      })
      .filter(Boolean),
  ),
];

// The governed kinds of property. `design: true` = the design's component CSS has literals of its own
// for this kind (radii, type sizes, a few colours and timings), so those literals are allowed as well.
const KINDS = [
  {
    props: /^(?!--)(?!(-webkit-)?mask)/, // colours, in any property but masks (a mask reads only alpha)
    match: COLOR,
    design: true,
    use: "a colour token (--surface-*, --text-*, --line*, --signal*, --danger, --ok, --edge, --shadow)",
  },
  {
    props: /^border(-[a-z]+)*-radius$/,
    match: LENGTH,
    design: true,
    use: "a radius token (--r-inline, --r-button, --r-row, --r-card, --r-block, --r-modal, --radius-pill)",
  },
  {
    props: /^font-size$/,
    match: NUMBER,
    allow: ["0", "100%", ...TEXT_SIZES],
    use: "the type scale (font: var(--meta|--item|--emphasis|--reading|--title|--code), --text-xs, --text-sm)",
  },
  {
    props: /^line-height$/,
    match: NUMBER,
    allow: ["0", "1", "100%"],
    design: true,
    use: "a type token's line (font: var(--meta|--item|--reading|…), --line-item, --line-reading)",
  },
  {
    props: /^font$/,
    match: LENGTH,
    use: "a type token (--meta, --control, --item, --reading, --heading, --title, --code)",
  },
  {
    props: /^font-weight$/,
    match: /\b\d+\b|\bbold(er)?\b|\blighter\b/g,
    allow: ["400", "600"],
    use: "400, 600 for titles, or var(--weight-medium) for emphasis",
  },
  {
    props: /^(padding|margin|gap|row-gap|column-gap)(-[a-z]+)*$/,
    match: LENGTH,
    use: "a spacing token (--stroke, --hair, --xs, --tight, --sm, --row-pad, --md, --lg, --xl, --section, --margin)",
  },
  {
    props: /^(transition|animation)(-duration|-delay)?$/,
    match: TIME,
    allow: ["0s", "0ms"],
    loops: true,
    design: true,
    use: "a duration token (--touch, --fade, --step, --shift, --beat)",
  },
  {
    props: /^(transition|animation)(-timing-function)?$/,
    match: EASING,
    loops: true,
    design: true,
    use: "an easing token (--ease, --settle, --flow) or linear",
  },
  {
    props: /^z-index$/,
    match: /-?\d+/g,
    allow: ["-1", "0", "1"],
    design: true,
    use: "a layer token (--z-sticky, --z-menu, --z-dialog, --z-toast)",
  },
];

// Add the literals the design itself uses, per kind.
const designDecls = DESIGN_SHEETS.flatMap((s) => declsIn(read(join(designCss, `${s}.css`))));
for (const kind of KINDS) {
  kind.allowed = new Set(kind.allow);
  if (!kind.design) continue;
  for (const [prop, value] of designDecls)
    if (kind.props.test(prop)) for (const [lit] of withoutVars(value).matchAll(kind.match)) kind.allowed.add(norm(lit));
}

const rule = (enabled) => (root, result) => {
  if (!enabled) return;
  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    const flag = (word, message) => report({ ruleName, result, node: decl, word, message });

    for (const [, name] of decl.value.matchAll(/var\(\s*(--[\w-]+)/g)) {
      if (tokens.has(name)) continue;
      if (legacy.has(name)) flag(name, messages.legacy(name, legacy.get(name)));
      else if (!local.has(name)) flag(name, messages.unknown(name));
    }
    if (prop.startsWith("--")) return; // a custom property's value is checked where it is read

    const value = withoutVars(decl.value.replace(/!important/i, ""));
    // an ambient loop (a spinner, a breathing dot) keeps its own period, as in design/
    const loop = /\binfinite\b/.test(value);
    for (const kind of KINDS) {
      if (!kind.props.test(prop) || (kind.loops && loop)) continue;
      for (const [lit] of value.matchAll(kind.match))
        if (!kind.allowed.has(norm(lit))) flag(lit, messages.rejected(prop, lit, kind.use));
    }
  });
};

rule.ruleName = ruleName;
rule.messages = messages;

export default createPlugin(ruleName, rule);
