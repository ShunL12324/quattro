// `pnpm check` (i18n): keeps the languages complete and the UI text out of the code.
//
// 1. Catalogs (src/i18n/locales/<locale>/<namespace>.json), against English (the reference):
//    the same namespaces and keys, every plural form the locale's CLDR rules need (and no others),
//    the same {{placeholders}}, no empty text.
// 2. Source (src/**/*.ts(x), outside src/i18n): no text a user reads written in the code —
//    Chinese in any string or JSX text, words in JSX text, words in title / aria-label /
//    placeholder / alt attributes — and no SVG <text>. Read through the TypeScript parser, so
//    comments, regular expressions and URLs are not mistaken for text.
//    A deliberate exception: `// i18n-ignore` on the line before (say why).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "src");
const localesDir = join(src, "i18n", "locales");
const REFERENCE = "en";
const errors = [];

// ---------------------------------------------------------------- 1. catalogs
const PLURAL = /_(zero|one|two|few|many|other)$/;
const flatten = (obj, prefix = "") =>
  Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]],
  );
const placeholders = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)[^}]*\}\}/g)].map((m) => m[1]).sort();

/** key → { forms: Set of plural forms ("" when not plural), vars, empty } */
function catalog(locale, ns) {
  const entries = flatten(JSON.parse(readFileSync(join(localesDir, locale, `${ns}.json`), "utf8")));
  const keys = new Map();
  for (const [key, value] of entries) {
    const m = key.match(PLURAL);
    const base = m ? key.slice(0, -m[0].length) : key;
    const k = keys.get(base) ?? { forms: new Set(), vars: new Set(), empty: false };
    k.forms.add(m ? m[1] : "");
    placeholders(value).forEach((v) => k.vars.add(v));
    if (typeof value !== "string" || !value.trim()) k.empty = true;
    keys.set(base, k);
  }
  return keys;
}

const locales = readdirSync(localesDir).filter((d) => statSync(join(localesDir, d)).isDirectory());
const namespaces = (l) =>
  readdirSync(join(localesDir, l))
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
const refNs = namespaces(REFERENCE);

for (const locale of locales) {
  const ns = namespaces(locale);
  for (const n of refNs.filter((x) => !ns.includes(x))) errors.push(`${locale}: missing namespace ${n}.json`);
  for (const n of ns.filter((x) => !refNs.includes(x))) errors.push(`${locale}: ${n}.json is not in ${REFERENCE}`);
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  for (const n of refNs.filter((x) => ns.includes(x))) {
    const ref = catalog(REFERENCE, n);
    const cur = catalog(locale, n);
    for (const [key, r] of ref) {
      const c = cur.get(key);
      const where = `${locale}/${n}.json: ${key}`;
      if (!c) {
        errors.push(`${where} is missing`);
        continue;
      }
      if (c.empty) errors.push(`${where} is empty`);
      const plural = !r.forms.has("");
      if (plural) {
        const have = [...c.forms];
        const need = categories.filter((f) => !c.forms.has(f));
        const extra = have.filter((f) => f === "" || !categories.includes(f));
        if (need.length) errors.push(`${where} needs plural forms: ${need.map((f) => `_${f}`).join(", ")}`);
        if (extra.length)
          errors.push(`${where} has forms ${locale} does not use: ${extra.map((f) => `_${f || "(none)"}`).join(", ")}`);
      } else if (!c.forms.has("") || c.forms.size > 1) {
        errors.push(`${where}: ${REFERENCE} has no plural forms for it, ${locale} should not either`);
      }
      const a = [...r.vars].sort().join(",");
      const b = [...c.vars].sort().join(",");
      if (a !== b) errors.push(`${where}: placeholders {${b}} differ from ${REFERENCE} {${a}}`);
    }
    for (const key of cur.keys()) if (!ref.has(key)) errors.push(`${locale}/${n}.json: ${key} is not in ${REFERENCE}`);
  }
}

// ---------------------------------------------------------------- 2. source
const CJK = /[　-〿㐀-䶿一-鿿＀-￯]/;
const WORD = /\p{L}{2,}/u;
// brand and technical names that are the same in every language
const KEEP = /^(Quattro|Claude Code|Codex|Antigravity|Ctrl|Esc|Enter|Shift|Alt|Tab|git|GitHub|[A-Z])$/;
const ATTRS = new Set(["title", "aria-label", "placeholder", "alt"]);

const files = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return p === join(src, "i18n") ? [] : files(p);
    return /\.(ts|tsx)$/.test(f) && !f.endsWith(".d.ts") ? [p] : [];
  });

for (const file of files(src)) {
  const text = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = text.split("\n");
  const report = (node, what, value) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    if (lines[line - 1]?.includes("i18n-ignore") || lines[line]?.includes("i18n-ignore")) return;
    errors.push(`${relative(root, file)}:${line + 1}: ${what}: ${JSON.stringify(value.trim().slice(0, 60))}`);
  };
  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (CJK.test(node.text)) report(node, "text in the code (move it to a locale file)", node.text);
    } else if (ts.isJsxText(node)) {
      const t = node.text.trim();
      if (t && (CJK.test(t) || (WORD.test(t) && !KEEP.test(t)))) report(node, "JSX text (use t())", t);
    } else if (ts.isJsxAttribute(node) && ATTRS.has(node.name.getText(sf)) && node.initializer) {
      const init = node.initializer;
      const lit = ts.isStringLiteral(init)
        ? init
        : ts.isJsxExpression(init) && init.expression && ts.isStringLiteral(init.expression)
          ? init.expression
          : null;
      if (lit && WORD.test(lit.text) && !KEEP.test(lit.text))
        report(lit, `${node.name.getText(sf)} attribute (use t())`, lit.text);
    } else if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText(sf) === "text"
    ) {
      report(node, "SVG <text> (text a user reads belongs in HTML, where it can be translated)", "<text>");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\n${errors.length} i18n problem(s)`);
  process.exit(1);
}
console.log(`i18n: ${locales.length} locales × ${refNs.length} namespaces complete; no UI text in the code`);
