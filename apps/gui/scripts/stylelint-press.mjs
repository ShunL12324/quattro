// Stylelint rule `quattro/press-color-only`: a pressed control only changes colour (lib press-feedback,
// boss #3818). A rule that matches while pressed (:active, or the design handbook's .pressed specimen)
// must not move or resize anything: no transform, scale, translate, rotate or zoom.
import stylelint from "stylelint";

const {
  createPlugin,
  utils: { report, ruleMessages },
} = stylelint;

const ruleName = "quattro/press-color-only";
const messages = ruleMessages(ruleName, {
  rejected: (prop) => `"${prop}" on press: a pressed control only changes colour, it does not move or resize`,
});

const PRESSED = /:active\b|\.pressed\b/;
const MOTION = /^(transform|scale|translate|rotate|zoom)$/;

const rule = (enabled) => (root, result) => {
  if (!enabled) return;
  root.walkRules((r) => {
    if (!PRESSED.test(r.selector)) return;
    r.walkDecls((decl) => {
      const prop = decl.prop.toLowerCase();
      // resetting to none undoes motion from elsewhere, which is what this rule asks for
      if (MOTION.test(prop) && !/^none$/i.test(decl.value.trim()))
        report({ ruleName, result, node: decl, word: decl.prop, message: messages.rejected(prop) });
    });
  });
};

rule.ruleName = ruleName;
rule.messages = messages;

export default createPlugin(ruleName, rule);
