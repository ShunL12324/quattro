// ESLint rule `quattro/no-import-cycle`: catches runtime (value) import cycles under
// `apps/gui/src/` without adding heavy import-resolver plugins. Type-only imports and exports
// (`import type`, `import { type X }`, `export type`) are ignored because TypeScript erases them.
//
// Builds the src/ runtime dependency graph once per ESLint run using TypeScript's fast syntax
// parser, then checks the current file's live AST edges against it. Known legacy cycles sit in
// eslint-suppressions.json (shrink-only), so any new cycle fails immediately.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, posix, relative, resolve, sep } from "node:path";

import ts from "typescript";

const toPosix = (p) => p.split(sep).join("/");
const SOURCE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const TEST_OR_DTS_RE = /(\.test\.[cm]?[jt]sx?|\.d\.[cm]?ts)$/;

const graphCache = new Map();

function isTrackedSource(relPosix) {
  if (TEST_OR_DTS_RE.test(relPosix)) return false;
  return SOURCE_EXTS.some((ext) => relPosix.endsWith(ext));
}

function walkSources(dir, srcRoot, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    if (statSync(full).isDirectory()) {
      walkSources(full, srcRoot, out);
    } else {
      const rel = toPosix(relative(srcRoot, full));
      if (isTrackedSource(rel)) out.push({ full, rel });
    }
  }
}

function resolveRelativeTarget(fromAbs, specifier, srcRoot) {
  if (typeof specifier !== "string" || !specifier.startsWith(".")) return null;
  const base = resolve(dirname(fromAbs), specifier);
  const candidates = [];

  // Allow explicit extension (e.g. "./foo.ts" or "./foo.js" mapping to "./foo.ts").
  candidates.push(base);
  if (base.endsWith(".js") || base.endsWith(".jsx")) {
    const stem = base.replace(/\.jsx?$/, "");
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }
  for (const ext of SOURCE_EXTS) candidates.push(`${base}${ext}`);
  for (const ext of SOURCE_EXTS) candidates.push(resolve(base, `index${ext}`));

  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    if (statSync(cand).isDirectory()) continue;
    const rel = toPosix(relative(srcRoot, cand));
    if (rel.startsWith("..") || posix.isAbsolute(rel)) return null;
    if (!isTrackedSource(rel)) return null;
    return rel;
  }
  return null;
}

function isTsImportTypeOnly(node) {
  const clause = node.importClause;
  if (!clause) return false; // side-effect import `import "./x"` is runtime
  if (clause.isTypeOnly) return true;
  if (clause.name) return false; // default value import
  const bindings = clause.namedBindings;
  if (!bindings) return false;
  if (ts.isNamespaceImport(bindings)) return false;
  return bindings.elements.length > 0 && bindings.elements.every((el) => el.isTypeOnly);
}

function isTsExportTypeOnly(node) {
  if (node.isTypeOnly) return true;
  if (node.exportClause && ts.isNamedExports(node.exportClause)) {
    return node.exportClause.elements.length > 0 && node.exportClause.elements.every((el) => el.isTypeOnly);
  }
  return false;
}

function extractRuntimeSpecifiersFromText(fileAbs, text) {
  const sf = ts.createSourceFile(fileAbs, text, ts.ScriptTarget.Latest, false);
  const specs = [];

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTsImportTypeOnly(node)) specs.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTsExportTypeOnly(node)) specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return specs;
}

function getGraph(srcRoot, useCache) {
  if (useCache && graphCache.has(srcRoot)) return graphCache.get(srcRoot);
  const files = [];
  walkSources(srcRoot, srcRoot, files);
  const adj = new Map();
  for (const { full, rel } of files) {
    const text = readFileSync(full, "utf8");
    const targets = new Set();
    for (const spec of extractRuntimeSpecifiersFromText(full, text)) {
      const target = resolveRelativeTarget(full, spec, srcRoot);
      if (target) targets.add(target);
    }
    adj.set(rel, targets);
  }
  if (useCache) graphCache.set(srcRoot, adj);
  return adj;
}

function isEstreeImportTypeOnly(node) {
  if (node.importKind === "type") return true;
  if (!node.specifiers || node.specifiers.length === 0) return false; // side-effect import
  return node.specifiers.every((s) => s.type === "ImportSpecifier" && s.importKind === "type");
}

function isEstreeExportTypeOnly(node) {
  if (node.exportKind === "type") return true;
  if (node.specifiers && node.specifiers.length > 0) {
    return node.specifiers.every((s) => s.exportKind === "type");
  }
  return false;
}

// Breadth-first search for the shortest path from `start` back to `goal`.
function findPath(adj, start, goal) {
  if (start === goal) return [goal];
  const visited = new Set([start]);
  const parent = new Map();
  const queue = [start];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    const nexts = adj.get(cur);
    if (!nexts) continue;
    for (const next of nexts) {
      if (next === goal) {
        const path = [goal];
        let step = cur;
        while (step !== undefined) {
          path.push(step);
          step = parent.get(step);
        }
        path.reverse();
        return path;
      }
      if (!visited.has(next)) {
        visited.add(next);
        parent.set(next, cur);
        queue.push(next);
      }
    }
  }
  return null;
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow runtime import cycles under apps/gui/src/",
    },
    schema: [
      {
        type: "object",
        properties: {
          srcRoot: { type: "string" },
          cache: { type: "boolean" },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      cycle: "Runtime import cycle: {{chain}}",
    },
  },
  create(context) {
    const filename = context.filename;
    if (!filename || filename === "<input>" || filename === "<text>") return {};

    const opts = context.options?.[0] ?? {};
    const srcRoot = opts.srcRoot ? resolve(opts.srcRoot) : resolve(context.cwd, "src");
    const absFile = resolve(filename);
    const relFile = toPosix(relative(srcRoot, absFile));
    if (relFile.startsWith("..") || posix.isAbsolute(relFile) || !isTrackedSource(relFile)) return {};

    const adj = getGraph(srcRoot, opts.cache !== false);

    function checkEdge(node, specifier) {
      const target = resolveRelativeTarget(absFile, specifier, srcRoot);
      if (!target) return;
      const tail = findPath(adj, target, relFile);
      if (tail) {
        context.report({
          node,
          messageId: "cycle",
          data: { chain: [relFile, ...tail].join(" -> ") },
        });
      }
    }

    return {
      ImportDeclaration(node) {
        if (!isEstreeImportTypeOnly(node)) checkEdge(node, node.source.value);
      },
      ExportNamedDeclaration(node) {
        if (node.source && !isEstreeExportTypeOnly(node)) checkEdge(node, node.source.value);
      },
      ExportAllDeclaration(node) {
        if (!isEstreeExportTypeOnly(node)) checkEdge(node, node.source.value);
      },
      ImportExpression(node) {
        if (node.source && node.source.type === "Literal" && typeof node.source.value === "string") {
          checkEdge(node, node.source.value);
        }
      },
    };
  },
};
