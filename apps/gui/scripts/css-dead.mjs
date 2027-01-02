// What check-css.mjs looks for over all files at once, which no lint rule for one sheet can see: tokens nobody
// reads, class names no source gives to an element, and retired names in code.
import postcss from "postcss";
import ts from "typescript";

import { RETIRED } from "./design-names.mjs";

const VAR = /var\(\s*(--[\w-]+)/g;
const NAME = /(?<![\w-])--[a-z][\w-]*/gi;

/** The pieces of text in a script that can become a class name or a property name: strings, the fixed parts of a
 *  template with what is open beside them, and the keys of objects. Comments and imports are none. */
export function textsOf(code, name = "x.tsx") {
  const texts = [];
  const add = (node, text, openStart = false, openEnd = false) => texts.push({ text, openStart, openEnd });
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) add(node, node.text);
    else if (ts.isTemplateHead(node)) add(node, node.text, false, true);
    else if (ts.isTemplateMiddle(node)) add(node, node.text, true, true);
    else if (ts.isTemplateTail(node)) add(node, node.text, true, false);
    else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) add(node, node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, code, ts.ScriptTarget.Latest, false));
  return texts;
}

/** Says of a class name whether these texts can make it: as a word, or as `run-${state}` and `${size}-row`. */
export function classUse(texts) {
  const words = new Set();
  const starts = new Set();
  const ends = new Set();
  for (const { text, openStart, openEnd } of texts) {
    const parts = text.split(/[^\w-]+/);
    parts.forEach((part, i) => {
      if (!part) return;
      const open = { start: openStart && i === 0, end: openEnd && i === parts.length - 1 };
      if (open.end && part.endsWith("-")) starts.add(part);
      if (open.start && part.startsWith("-")) ends.add(part);
      words.add(part);
    });
  }
  return (name) =>
    words.has(name) || [...starts].some((s) => name.startsWith(s)) || [...ends].some((e) => name.endsWith(e));
}

/** `[{ file, fault }]`: each class of these sheets that `used` does not know, once for each rule that names it. */
export function deadClasses(sheets, used) {
  const faults = [];
  for (const { file, css } of sheets)
    postcss.parse(css).walkRules((rule) => {
      if (rule.parent?.type === "atrule" && /keyframes$/.test(rule.parent.name)) return;
      const names = new Set([...rule.selector.matchAll(/\.(-?[a-z_][\w-]*)/gi)].map((m) => m[1]));
      for (const name of names) if (!used(name)) faults.push({ file, fault: `dead class .${name}` });
    });
  return faults;
}

/** The tokens of tokens.css nobody reads, also not by way of another token, and the retired ones it still has.
 *  A retired one is a fault from the start: when its last reader goes, nothing new is wrong. */
export function deadTokens(file, tokensCss, otherSheets, codes) {
  const reads = new Map();
  const read = new Set();
  postcss.parse(tokensCss).walkDecls((decl) => {
    const names = [...decl.value.matchAll(VAR)].map((m) => m[1]);
    if (!decl.prop.startsWith("--")) for (const name of names) read.add(name);
    else reads.set(decl.prop, [...(reads.get(decl.prop) ?? []), ...names]);
  });
  for (const css of otherSheets)
    postcss.parse(css).walkDecls((decl) => {
      for (const m of decl.value.matchAll(VAR)) read.add(m[1]);
    });
  for (const texts of codes) for (const { text } of texts) for (const [name] of text.matchAll(NAME)) read.add(name);
  // a Set goes on to what is added while it is walked
  for (const name of read) for (const next of reads.get(name) ?? []) read.add(next);
  return [...reads.keys()].flatMap((name) => {
    if (RETIRED.has(name)) return [{ file, fault: `retired token ${name}` }];
    return read.has(name) ? [] : [{ file, fault: `unread token ${name}` }];
  });
}

/** Retired names in the strings of one script, each time they stand there. */
export function retiredInCode(file, texts) {
  return texts.flatMap(({ text }) =>
    [...text.matchAll(NAME)]
      .filter(([name]) => RETIRED.has(name))
      .map(([name]) => ({ file, fault: `${name} is retired` })),
  );
}
