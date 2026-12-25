// What members say to each other, folded.
import { threads } from "./data.js";

const m = (from, to, at, en, zh) => ["to", at, [en, zh], from, to];
threads.find((t) => t.id === "checkout").chat.splice(2, 0,
  m("Kai", ["June"], "19:20", "The cart store changes under you: it keeps its content on a reload now. Take it before you touch it.", "购物车的存储我在改：刷新后会保留内容。你先更新再动它。"),
  m("June", ["Kai"], "19:21", "Taken. I read it and do not change the file.", "已更新。我只读，不改这个文件。"),
  m("Otto", ["June"], "19:44", "An expired card gives no message at all in the old form. Shall the new one say it under the number?", "旧表单里卡过期时没有任何提示。新表单在卡号下面提示吗？"),
  m("June", ["Otto"], "19:45", "Yes, under the number. The text is in locales/en.json already.", "对，在卡号下面。文字已经在 locales/en.json 里。"),
  m("Tess", ["June"], "19:52", "The keyboard hides the pay button on the small phone.", "小屏手机上键盘挡住了付款按钮。"),
  m("June", ["Tess"], "19:53", "The button moves above the keyboard with the one page. Please look again then.", "合成一页后按钮会在键盘上方。到时请再看一次。"));

/** Neighbours that are all between members make one stretch; a full message ends it, so an old line never moves. */
export function stretches(list) {
  const out = [];
  for (const x of list) if (x[0] !== "to") out.push(x); else if (out.at(-1)?.[0] === "fold") out.at(-1)[1].push(x); else out.push(["fold", [x]]);
  return out;
}
/** Inside a stretch: by who talks with whom. A card would tear Theo and June apart (their one exchange runs over two). */
export function exchanges(list) {
  const by = new Map();
  for (const x of list) { const k = [x[3], x[4][0]].sort().join(); by.set(k, [...(by.get(k) ?? []), x]); }
  return [...by.values()];
}
export const names = (l) => [...new Set(l.flatMap((x) => [x[3], x[4][0]]))];
