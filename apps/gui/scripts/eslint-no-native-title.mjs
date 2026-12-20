// ESLint rule `quattro/no-native-title`: no native browser `title=` tooltips on DOM elements in the
// desktop app (#card-877). Every hover tooltip uses `tip()` from `ui/tooltip.ts` (`data-tip` +
// `aria-description`) so tooltips share the app's floating bubble instead of OS chrome. Where a
// label is only an accessible name, use `aria-label`. Real DOM exceptions (e.g. `<iframe title>`)
// require an inline eslint-disable comment explaining why.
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
