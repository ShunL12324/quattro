// ESLint rule `quattro/no-native-title`: no native browser `title=` tooltips on DOM elements in the
// desktop app (#card-877). Every hover tooltip uses `tip()` from `ui/tooltip.ts` (`data-tip` +
// `aria-description`) so tooltips share the app's floating bubble instead of OS chrome. Where a
// label is only an accessible name, use `aria-label`. Real DOM exceptions (e.g. `<iframe title>`)
// require an inline eslint-disable comment explaining why.
function unwrap(node) {
  let cur = node;
  while (
    cur &&
    (cur.type === "TSAsExpression" ||
      cur.type === "TSSatisfiesExpression" ||
      cur.type === "TSTypeAssertion" ||
      cur.type === "TSNonNullExpression" ||
      cur.type === "ParenthesizedExpression")
  ) {
    cur = cur.expression;
  }
  return cur;
}

function findVariable(scope, name) {
  for (let s = scope; s; s = s.upper) {
    const v = s.set.get(name);
    if (v) return v;
  }
  return null;
}

function isTitleProp(prop) {
  if (prop.type !== "Property") return false;
  if (!prop.computed && prop.key.type === "Identifier") return prop.key.name === "title";
  if (prop.key.type === "Literal") return prop.key.value === "title";
  return false;
}

function hasNativeTitle(expr, scope, seen = new Set()) {
  const node = unwrap(expr);
  if (!node || seen.has(node)) return false;
  seen.add(node);
  if (node.type === "ObjectExpression") {
    return node.properties.some((prop) =>
      prop.type === "SpreadElement" ? hasNativeTitle(prop.argument, scope, seen) : isTitleProp(prop),
    );
  }
  if (node.type === "ConditionalExpression") {
    return hasNativeTitle(node.consequent, scope, seen) || hasNativeTitle(node.alternate, scope, seen);
  }
  if (node.type === "LogicalExpression") {
    return hasNativeTitle(node.left, scope, seen) || hasNativeTitle(node.right, scope, seen);
  }
  if (node.type === "Identifier") {
    const variable = findVariable(scope, node.name);
    if (!variable) return false;
    return variable.defs.some(
      (def) =>
        def.node.type === "VariableDeclarator" && def.node.init && hasNativeTitle(def.node.init, variable.scope, seen),
    );
  }
  return false;
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow native DOM title attributes in favour of ui/tooltip.ts tip()",
    },
    schema: [],
    messages: {
      nativeTitle:
        "Avoid native DOM `title=` tooltip on <{{tag}}>; use `{...tip(...)}` from ui/tooltip.ts, or `aria-label` for an accessible name only.",
      nativeSetTitle: 'Avoid `setAttribute("title", ...)`; use `tip()` / `data-tip` from ui/tooltip.ts instead.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || !/^[a-z]/.test(node.name.name)) return;
        for (const attr of node.attributes) {
          if (attr.type === "JSXAttribute" && attr.name.type === "JSXIdentifier" && attr.name.name === "title") {
            context.report({
              node: attr,
              messageId: "nativeTitle",
              data: { tag: node.name.name },
            });
          } else if (
            attr.type === "JSXSpreadAttribute" &&
            hasNativeTitle(attr.argument, context.sourceCode.getScope(node))
          ) {
            context.report({
              node: attr,
              messageId: "nativeTitle",
              data: { tag: node.name.name },
            });
          }
        }
      },
      CallExpression(node) {
        if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.property.type === "Identifier" &&
          node.callee.property.name === "setAttribute" &&
          node.arguments.length >= 1 &&
          node.arguments[0].type === "Literal" &&
          node.arguments[0].value === "title"
        ) {
          context.report({ node, messageId: "nativeSetTitle" });
        }
      },
    };
  },
};
