// Stylelint rule `quattro/design-tokens`: the app and the design's own sheets draw with the design system's
// values (design/ is the source, lib design-is-source). In the governed properties a value is a token from
// design/css/tokens.css, whoever writes it: a literal in the kit is as much drift as one in the app, and permits
// nothing. A retired name (design-names.mjs) fails with the name that took its place, and a var() nobody defines
// fails too. What was there when this came in stands in css-baseline.json, see check-css.mjs.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import stylelint from "stylelint";

import { CORNERS, RETIRED } from "./design-names.mjs";

const {
  createPlugin,
  utils: { report, ruleMessages },
} = stylelint;

const ruleName = "quattro/design-tokens";
const messages = ruleMessages(ruleName, {
  rejected: (prop, raw, use) => `${raw} in "${prop}" is not a design value: use ${use}`,
  retired: (name, use) => `${name} is retired: use ${use}`,
  unknown: (name) => `${name} is neither a design token nor a custom property somebody sets`,
});

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "src");
const design = join(here, "..", "..", "..", "design");
const designCss = join(design, "css");
const read = (path) => readFileSync(path, "utf8");
const filesIn = (dir, pattern) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => pattern.test(f))
    .map((f) => join(dir, f));

const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const definedIn = (text) => [...text.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)].map((m) => m[1]);
const declsIn = (text) => [...text.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:\s*([^;{}]+)/g)].map((m) => [m[1], m[2]]);
const varsIn = (value) => [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]);

// The sheets of the kit (what kit.css imports) are part of the app, the others in design/css are the handbook.
const KIT = new Set([...read(join(designCss, "kit.css")).matchAll(/@import\s+"\.\/([\w-]+\.css)"/g)].map((m) => m[1]));
const designSheets = readdirSync(designCss)
  .filter((f) => f.endsWith(".css"))
  .map((f) => ({ name: f, text: withoutComments(read(join(designCss, f))) }));
const appSheets = filesIn(src, /\.css$/).map((f) => withoutComments(read(f)));

// Every custom property somebody defines: in a sheet, or from code.
const known = new Set(designSheets.filter((s) => KIT.has(s.name)).flatMap((s) => definedIn(s.text)));
for (const text of appSheets) for (const name of definedIn(text)) known.add(name);
const setInCode = (files, into) => {
  for (const f of files) for (const m of read(f).matchAll(/["'`](--[\w-]+)["'`]/g)) into.add(m[1]);
};
setInCode(filesIn(src, /\.tsx?$/), known);
// (what the app draws of design/js writes them in the markup)
for (const f of filesIn(join(design, "js", "lib"), /\.js$/)) for (const name of definedIn(read(f))) known.add(name);
// The handbook's own, for its sheets alone: its pages write them in the markup too.
const knownInHandbook = new Set(designSheets.flatMap((s) => definedIn(s.text)));
for (const f of filesIn(join(design, "js"), /\.js$/))
  for (const m of read(f).matchAll(/--[a-z][\w-]*/g)) knownInHandbook.add(m[0]);

/** The value with every var(…) replaced by a placeholder; what it falls back to stays, for that is drawn too. */
function withoutVars(value) {
  return value.replace(/var\(\s*--[\w-]+\s*(,)?/g, (_, fallback) => (fallback ? "V(" : "("));
}

const norm = (literal) => literal.toLowerCase().replace(/\s+/g, "");

const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab)\([^)]*\)|\b(?:white|black)\b/gi;
const LENGTH = /(?<![\w.#-])-?\d*\.?\d+(?:px|rem|em)\b/g;
const NUMBER = /(?<![\w.#-])-?\d*\.?\d+(?:px|rem|em|%)?(?![\w%])/g;
// Only px and rem: an em or a percentage follows the text or the box around it.
const HEIGHT = /(?<![\w.#-])-?\d*\.?\d+(?:px|rem)\b/g;
// In a font-size a number without a unit is a factor, not a size.
const SIZE = /(?<![\w.#-])-?\d*\.?\d+(?:px|rem|em|%)(?![\w%])/g;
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

// The governed kinds of property. `allow` are the only literals: a value the tokens have no name for is a
// question to the design, not a number here.
const KINDS = [
  {
    props: /^(?!--)(?!(-webkit-)?mask)/, // colours, in any property but masks (a mask reads only alpha)
    match: COLOR,
    use: "a colour token (--surface-*, --ink, --muted, --off, --line*, --signal*, --danger, --ok, --edge, --shadow)",
  },
  {
    props: /^border(-[a-z]+)*-radius$/,
    match: LENGTH,
    use: `a corner (${CORNERS.join(", ")})`,
  },
  {
    props: /^font-size$/,
    match: SIZE,
    allow: ["100%", ...TEXT_SIZES],
    use: "the type scale (font: var(--meta|--item|--emphasis|--reading|--title|--code), --text-xs, --text-sm)",
  },
  {
    props: /^line-height$/,
    match: NUMBER,
    allow: ["0", "1", "100%"],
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
    use: "a spacing token (--stroke, --u1 to --u10)",
  },
  {
    // a row, a control, a mark; from 64px on it is the size of a part of the window, which belongs to its sheet
    props: /^(min-|max-)?(height|block-size)$/,
    match: HEIGHT,
    allows: (lit) => Math.abs(parseFloat(lit)) * (lit.endsWith("rem") ? 16 : 1) >= 64,
    use: "a height (--hit-s, --hit, --row, --row-l, --row-xl), or for a small mark --stroke, --u1 to --u10, --icon-*",
  },
  {
    props: /^(transition|animation)(-duration|-delay)?$/,
    match: TIME,
    loops: true,
    use: "a duration token (--touch, --fade, --step, --shift)",
  },
  {
    props: /^(transition|animation)(-timing-function)?$/,
    match: EASING,
    loops: true,
    use: "an easing token (--ease, --flow, --exit) or linear",
  },
  {
    props: /^z-index$/,
    match: /-?\d+/g,
    allow: ["-1"], // behind the words of its own box
    use: "a layer token (--z-body, --z-sticky, --z-menu, --z-dialog, --z-toast)",
  },
];
const ZERO = /^-?0(px|rem|em|%|m?s)$/;
const allows = (kind, lit) => ZERO.test(lit) || kind.allow?.includes(norm(lit)) || kind.allows?.(norm(lit)) || false;

// A sheet's own custom property is checked as what it is read for: `--h: 37px; height: var(--h)` is a height.
const readFor = new Map();
const noteReads = (prop, value, into) => {
  for (const name of varsIn(value))
    for (const kind of KINDS)
      if (kind.props.test(prop) && !(kind.loops && /\binfinite\b/.test(value))) {
        if (!into.has(name)) into.set(name, new Set());
        into.get(name).add(kind);
      }
};
for (const text of [...designSheets.map((s) => s.text), ...appSheets])
  for (const [prop, value] of declsIn(text)) noteReads(prop, value, readFor);

const rule = (enabled) => (root, result) => {
  if (!enabled) return;
  const file = (root.source?.input.file ?? "").replace(/\\/g, "/");
  const sheet = /\/design\/css\/([\w-]+\.css)$/.exec(file)?.[1];
  const handbook = sheet !== undefined && !KIT.has(sheet);
  const own = new Set();
  const ownReads = new Map();
  root.walkDecls((decl) => {
    if (decl.prop.startsWith("--")) own.add(decl.prop);
    else noteReads(decl.prop.toLowerCase(), decl.value, ownReads);
  });

  root.walkDecls((decl) => {
    const prop = decl.prop.startsWith("--") ? decl.prop : decl.prop.toLowerCase();
    const flag = (word, message) => report({ ruleName, result, node: decl, word, message });

    // to set a retired name keeps it alive as much as to read it
    for (const name of [...(prop.startsWith("--") ? [prop] : []), ...varsIn(decl.value)]) {
      if (RETIRED.has(name)) flag(name, messages.retired(name, RETIRED.get(name)));
      else if (!known.has(name) && !own.has(name) && !(handbook && knownInHandbook.has(name)))
        flag(name, messages.unknown(name));
    }

    const value = withoutVars(decl.value.replace(/!important/i, ""));
    // an ambient loop (a spinner, a breathing dot) keeps its own period, as in design/
    const loop = /\binfinite\b/.test(value);
    const kinds = prop.startsWith("--")
      ? new Set([...(readFor.get(prop) ?? []), ...(ownReads.get(prop) ?? [])])
      : KINDS.filter((kind) => kind.props.test(prop));
    const said = new Set(); // a custom property can be read as several kinds: one answer for each place
    for (const kind of kinds) {
      if (kind.loops && loop) continue;
      for (const m of value.matchAll(kind.match)) {
        if (allows(kind, m[0]) || said.has(m.index)) continue;
        said.add(m.index);
        flag(m[0], messages.rejected(prop, m[0], kind.use));
      }
    }
  });
};

rule.ruleName = ruleName;
rule.messages = messages;

export default createPlugin(ruleName, rule);
