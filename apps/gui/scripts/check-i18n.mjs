// `pnpm check` (i18n): keeps the languages complete, the UI text out of the code, and the daemon and
// the app agreeing on codes. `node scripts/check-i18n.mjs --write-types` rewrites the key types.
//
// 1. Catalogs (src/i18n/locales/<locale>/<namespace>.json), against English (the reference):
//    the same namespaces and keys; every plural form the locale's CLDR rules need (and no others);
//    in every form the same {{placeholders}} as the reference (a plural form may leave out {{count}});
//    no empty text.
// 2. Source (src/**/*.ts(x), outside src/i18n): no text a user reads written in the code —
//    Chinese in any string, words in JSX text or in strings rendered as JSX children, words in
//    title / aria-label / placeholder / alt — and no SVG <text>. Read through the TypeScript parser,
//    so comments, regular expressions and URLs are not mistaken for text.
//    A deliberate exception: `// i18n-ignore` on the line before (say why).
// 3. Codes: every error code the daemon or the desktop shell raises (`coded("…"`) has a key in
//    errors.json; every notice code (crate::coded::Notice) has one in notices.json and an entry in
//    lib/notice.ts, which knows no other codes.
// 4. Key types: src/i18n/resources.d.ts gives every key its English text as a literal type, so a
//    missing or misnamed {{placeholder}} argument is a type error. Generated from the English files
//    (--write-types); the check fails when it is out of date.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const walk = (dir, keep) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p, keep) : keep(p) ? [p] : [];
  });

export function findMissingRustErrorCodes(repoDir, guiDir, knownCodes) {
  const rust = [
    ...walk(join(repoDir, "crates", "quattro", "src"), (p) => p.endsWith(".rs")),
    ...walk(join(guiDir, "src-tauri", "src"), (p) => p.endsWith(".rs")),
  ];
  const rel = (p) => relative(repoDir, p).replaceAll("\\", "/");
  const missing = [];
  for (const file of rust) {
    for (const m of readFileSync(file, "utf8").matchAll(/\bcoded\(\s*"(\w+)"/g))
      if (!knownCodes.has(m[1])) missing.push(`${rel(file)}: error code "${m[1]}" has no key in errors.json`);
  }
  return missing;
}

const isMain =
  Boolean(process.argv[1]) && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isMain) {
  const { default: ts } = await import("typescript");

  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const repo = join(root, "..", "..");
  const src = join(root, "src");
  const localesDir = join(src, "i18n", "locales");
  const typesFile = join(src, "i18n", "resources.d.ts");
  const REFERENCE = "en";
  const errors = [];

  const json = (locale, ns) => JSON.parse(readFileSync(join(localesDir, locale, `${ns}.json`), "utf8"));

  // ---------------------------------------------------------------- 1. catalogs
  const PLURAL = /_(zero|one|two|few|many|other)$/;
  const flatten = (obj, prefix = "") =>
    Object.entries(obj).flatMap(([k, v]) =>
      v && typeof v === "object" ? flatten(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]],
    );
  const placeholders = (s) => new Set([...String(s).matchAll(/\{\{\s*([\w.]+)[^}]*\}\}/g)].map((m) => m[1]));

  /** base key → { forms: Map(form → placeholders), empty } ("" is the form of a key with no plurals) */
  function catalog(locale, ns) {
    const keys = new Map();
    for (const [key, value] of flatten(json(locale, ns))) {
      const m = key.match(PLURAL);
      const base = m ? key.slice(0, -m[0].length) : key;
      const k = keys.get(base) ?? { forms: new Map(), empty: false };
      k.forms.set(m ? m[1] : "", placeholders(value));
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
  const refCatalogs = Object.fromEntries(refNs.map((n) => [n, catalog(REFERENCE, n)]));
  const show = (set) => `{${[...set].sort().join(", ")}}`;

  for (const locale of locales) {
    const ns = namespaces(locale);
    for (const n of refNs.filter((x) => !ns.includes(x))) errors.push(`${locale}: missing namespace ${n}.json`);
    for (const n of ns.filter((x) => !refNs.includes(x))) errors.push(`${locale}: ${n}.json is not in ${REFERENCE}`);
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    for (const n of refNs.filter((x) => ns.includes(x))) {
      const ref = refCatalogs[n];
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
          const need = categories.filter((f) => !c.forms.has(f));
          const extra = [...c.forms.keys()].filter((f) => f === "" || !categories.includes(f));
          if (need.length) errors.push(`${where} needs plural forms: ${need.map((f) => `_${f}`).join(", ")}`);
          if (extra.length)
            errors.push(
              `${where} has forms ${locale} does not use: ${extra.map((f) => `_${f || "(none)"}`).join(", ")}`,
            );
        } else if (!c.forms.has("") || c.forms.size > 1) {
          errors.push(`${where}: ${REFERENCE} has no plural forms for it, ${locale} should not either`);
        }
        // every form says the same values as the reference; a plural form may leave the number out ("1 file")
        const want = new Set([...r.forms.values()].flatMap((v) => [...v]));
        for (const [form, vars] of c.forms) {
          const have = new Set(vars);
          if (plural) have.add("count");
          const wantHere = new Set(want);
          if (plural) wantHere.add("count");
          if (show(have) !== show(wantHere))
            errors.push(
              `${where}${form ? `_${form}` : ""}: placeholders ${show(vars)} differ from ${REFERENCE} ${show(want)}`,
            );
        }
      }
      for (const key of cur.keys())
        if (!ref.has(key)) errors.push(`${locale}/${n}.json: ${key} is not in ${REFERENCE}`);
    }
  }

  // ---------------------------------------------------------------- 2. source
  const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/;
  const WORD = /\p{L}{2,}/u;
  // brand and technical names that are the same in every language
  const KEEP = /^(Quattro|Claude Code|Codex|Antigravity|Ctrl|Esc|Enter|Shift|Alt|Tab|git|GitHub|[A-Z])$/;
  const ATTRS = new Set(["title", "aria-label", "placeholder", "alt"]);

  const VALUE_OPS = new Set([
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.QuestionQuestionToken,
  ]);
  /**
   * A string that ends up as a JSX child: `{"…"}`, `{x ? "…" : "…"}`, `{x && "…"}` — as the value
   * shown, not as an operand of a comparison or a condition (`{m.status === "working" && …}`).
   */
  function renderedAsChild(node) {
    let n = node;
    let p = node.parent;
    for (;;) {
      if (ts.isParenthesizedExpression(p)) {
        [n, p] = [p, p.parent];
      } else if (ts.isConditionalExpression(p) && n !== p.condition) {
        [n, p] = [p, p.parent];
      } else if (ts.isBinaryExpression(p) && VALUE_OPS.has(p.operatorToken.kind) && n === p.right) {
        [n, p] = [p, p.parent];
      } else break;
    }
    return !!p && ts.isJsxExpression(p) && !!p.parent && (ts.isJsxElement(p.parent) || ts.isJsxFragment(p.parent));
  }

  const sources = walk(src, (p) => /\.(ts|tsx)$/.test(p) && !p.endsWith(".d.ts") && !p.startsWith(join(src, "i18n")));
  for (const file of sources) {
    const text = readFileSync(file, "utf8");
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const lines = text.split("\n");
    const report = (node, what, value) => {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      if (lines[line - 1]?.includes("i18n-ignore") || lines[line]?.includes("i18n-ignore")) return;
      errors.push(`${relative(root, file)}:${line + 1}: ${what}: ${JSON.stringify(value.trim().slice(0, 60))}`);
    };
    const words = (s) => WORD.test(s) && !KEEP.test(s.trim());
    const visit = (node) => {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)
      ) {
        if (CJK.test(node.text)) report(node, "text in the code (move it to a locale file)", node.text);
        else if (ts.isStringLiteral(node) && renderedAsChild(node) && words(node.text))
          report(node, "string rendered as JSX (use t())", node.text);
      } else if (ts.isJsxText(node)) {
        const t = node.text.trim();
        if (t && (CJK.test(t) || words(t))) report(node, "JSX text (use t())", t);
      } else if (ts.isJsxAttribute(node) && ATTRS.has(node.name.getText(sf)) && node.initializer) {
        const init = node.initializer;
        const lit = ts.isStringLiteral(init)
          ? init
          : ts.isJsxExpression(init) && init.expression && ts.isStringLiteral(init.expression)
            ? init.expression
            : null;
        if (lit && words(lit.text)) report(lit, `${node.name.getText(sf)} attribute (use t())`, lit.text);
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

  // ---------------------------------------------------------------- 3. codes shared with the daemon
  errors.push(...findMissingRustErrorCodes(repo, root, refCatalogs.errors));
  const codedRs = readFileSync(join(repo, "crates", "quattro", "src", "coded.rs"), "utf8");
  const noticeCodes = new Set([...codedRs.matchAll(/code(?::| =) "(\w+)"/g)].map((m) => m[1]));
  for (const code of noticeCodes)
    if (!refCatalogs.notices.has(code)) errors.push(`coded.rs: notice "${code}" has no key in notices.json`);
  const noticeTs = readFileSync(join(src, "lib", "notice.ts"), "utf8");
  const params = noticeTs.match(/interface NoticeParams \{([\s\S]*?)\n\}/)?.[1] ?? "";
  const known = new Set([...params.matchAll(/^\s+(\w+): \{/gm)].map((m) => m[1]));
  for (const code of noticeCodes) if (!known.has(code)) errors.push(`lib/notice.ts does not know the notice "${code}"`);
  // no longer written, but chats from before have them
  const former = new Set(["chain_paused", "thread_started", "wake_failed", "wake_check_failing"]);
  for (const code of known)
    if (!noticeCodes.has(code) && !former.has(code))
      errors.push(`lib/notice.ts knows "${code}", which the daemon never writes (coded.rs)`);

  // ---------------------------------------------------------------- 4. key types
  function literalType(obj, indent = "    ") {
    return `{\n${Object.entries(obj)
      .map(
        ([k, v]) =>
          `${indent}${JSON.stringify(k)}: ${v && typeof v === "object" ? literalType(v, indent + "  ") : JSON.stringify(v)};`,
      )
      .join("\n")}\n${indent.slice(2)}}`;
  }
  const types = `// Generated by scripts/check-i18n.mjs --write-types from locales/${REFERENCE}: do not edit.
// Every key with its English text as a literal type, so i18next checks {{placeholder}} arguments.
export interface Resources {
${refNs.map((n) => `  ${JSON.stringify(n)}: ${literalType(json(REFERENCE, n))};`).join("\n")}
}
`;
  if (process.argv.includes("--write-types")) {
    writeFileSync(typesFile, types);
    console.log(`wrote ${relative(root, typesFile)}`);
  } else {
    let current = "";
    try {
      current = readFileSync(typesFile, "utf8");
    } catch {
      // missing: reported below
    }
    if (current.replace(/\r\n/g, "\n") !== types)
      errors.push(`${relative(root, typesFile)} is out of date: run \`pnpm i18n:types\``);
  }

  if (errors.length) {
    console.error(errors.join("\n"));
    console.error(`\n${errors.length} i18n problem(s)`);
    process.exit(1);
  }
  console.log(
    `i18n: ${locales.length} locales × ${refNs.length} namespaces complete; no UI text in the code; codes agree`,
  );
}
