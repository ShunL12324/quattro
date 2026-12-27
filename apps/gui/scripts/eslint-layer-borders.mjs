// ESLint rule `quattro/layer-borders`: keeps the frontend dependency layers one-way under
// `apps/gui/src/`: i18n / design -> lib -> ui -> features -> app, with `main.tsx` as the sole
// entry point (and the only TS file importing `@design/*` runtime scripts). `design/` cannot
// import `lib/store` or `lib/api`. Production files may not import test files or reach outside
// `apps/gui/src/`.
import { dirname, posix, relative, resolve, sep } from "node:path";

const toPosix = (p) => p.split(sep).join("/");

// For each top-level folder under `src/`, the layers it is forbidden to import from.
const FORBIDDEN = {
  i18n: new Set(["design", "lib", "ui", "features", "app"]),
  design: new Set(["ui", "features", "app"]),
  lib: new Set(["ui", "features", "app"]),
  ui: new Set(["features", "app"]),
  features: new Set(["app"]),
};

// Subtree borders within allowed layers (e.g. `design/` may use small pure `lib/` helpers like
// `lib/away`, but must never depend on application state or daemon API modules).
const FORBIDDEN_SUBTREES = {
  design: ["lib/store", "lib/api"],
};

const TEST_FILE_RE = /\.test(\.[cm]?[jt]sx?)?$/;

function resolveSrcRoot(context) {
  const configured = context.options?.[0]?.srcRoot;
  if (configured) return resolve(configured);
  return resolve(context.cwd, "src");
}

function isTestPath(relPosix) {
  return TEST_FILE_RE.test(relPosix) || relPosix.startsWith("test/") || relPosix.includes("/test/");
}

function checkSpecifier(context, node, raw, info) {
  if (typeof raw !== "string" || !raw) return;

  if (raw.startsWith("@design/")) {
    if (info.relFile !== "main.tsx") {
      context.report({ node, messageId: "designAssetOnlyMain", data: { specifier: raw } });
    }
    return;
  }

  // Bare package imports (e.g. "react", "@tauri-apps/api/core") are not layer crossings.
  if (!raw.startsWith(".")) return;

  const targetAbs = resolve(dirname(info.absFile), raw);
  const relTarget = toPosix(relative(info.srcRoot, targetAbs));

  if (relTarget.startsWith("..") || posix.isAbsolute(relTarget)) {
    context.report({ node, messageId: "outsideSrc", data: { specifier: raw } });
    return;
  }

  if (isTestPath(relTarget)) {
    context.report({ node, messageId: "noTestImport", data: { specifier: raw } });
    return;
  }

  const forbidden = FORBIDDEN[info.layer];
  if (!forbidden) return;

  const targetLayer = relTarget.split("/")[0];
  if (forbidden.has(targetLayer)) {
    context.report({
      node,
      messageId: "forbiddenLayer",
      data: { fromLayer: info.layer, toLayer: targetLayer, specifier: raw },
    });
    return;
  }

  const forbiddenSubtrees = FORBIDDEN_SUBTREES[info.layer];
  if (forbiddenSubtrees) {
    const cleanTarget = relTarget.replace(/\.[cm]?[jt]sx?$/, "");
    const match = forbiddenSubtrees.find((prefix) => cleanTarget === prefix || cleanTarget.startsWith(`${prefix}/`));
    if (match) {
      context.report({
        node,
        messageId: "forbiddenLayer",
        data: { fromLayer: info.layer, toLayer: match, specifier: raw },
      });
    }
  }
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Enforce one-way dependency layers under apps/gui/src/",
    },
    schema: [
      {
        type: "object",
        properties: { srcRoot: { type: "string" } },
        additionalProperties: false,
      },
    ],
    messages: {
      forbiddenLayer: 'Layer "{{fromLayer}}" must not import from "{{toLayer}}" ("{{specifier}}").',
      designAssetOnlyMain: 'Only src/main.tsx may import runtime assets from "@design/*" ("{{specifier}}").',
      noTestImport: 'Production code must not import test file "{{specifier}}".',
      outsideSrc: 'App source must not import outside apps/gui/src ("{{specifier}}").',
    },
  },
  create(context) {
    const filename = context.filename;
    if (!filename || filename === "<input>" || filename === "<text>") return {};

    const srcRoot = resolveSrcRoot(context);
    const absFile = resolve(filename);
    const relFile = toPosix(relative(srcRoot, absFile));
    if (relFile.startsWith("..") || posix.isAbsolute(relFile)) return {};
    if (isTestPath(relFile)) return {};

    const parts = relFile.split("/");
    const layer = parts.length > 1 ? parts[0] : "";
    const info = { srcRoot, absFile, relFile, layer };

    return {
      ImportDeclaration(node) {
        checkSpecifier(context, node, node.source.value, info);
      },
      ExportNamedDeclaration(node) {
        if (node.source) checkSpecifier(context, node, node.source.value, info);
      },
      ExportAllDeclaration(node) {
        checkSpecifier(context, node, node.source.value, info);
      },
      ImportExpression(node) {
        if (node.source && node.source.type === "Literal" && typeof node.source.value === "string") {
          checkSpecifier(context, node, node.source.value, info);
        }
      },
    };
  },
};
