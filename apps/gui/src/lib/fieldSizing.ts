/** Whether a textarea can size itself to its text (`field-sizing: content`, set in the kit). Where it
 *  can, script never measures one: setting `height: auto` and reading `scrollHeight` per keystroke
 *  forced a layout of the whole conversation on every key (#card-498). */
export const sizesItself = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");
