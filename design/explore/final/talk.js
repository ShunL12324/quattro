// What members say to each other, folded. The stretch is our own chat of 26 December, 03:13 to 03:21, shortened:
// the same people, times and order, five exchanges that cross each other.
import { threads } from "./data.js";

const m = (from, to, at, en, zh) => ["to", at, [en, zh], from, to];
threads.find((t) => t.id === "checkout").chat.splice(2, 0,
  m("Kai", ["June"], "19:20", "The cart store changes under you: it keeps its content on a reload now. Take it before you touch it.", "购物车的存储我在改：刷新后会保留内容。你先更新再动它。"),
  m("June", ["Kai"], "19:21", "Taken. I read it and do not change the file.", "已更新。我只读，不改这个文件。"),
  m("Otto", ["June"], "19:44", "An expired card gives no message at all in the old form. Shall the new one say it under the number?", "旧表单里卡过期时没有任何提示。新表单在卡号下面提示吗？"),
  m("June", ["Otto"], "19:45", "Yes, under the number. The text is in locales/en.json already.", "对，在卡号下面。文字已经在 locales/en.json 里。"),
  m("Tess", ["June"], "19:52", "The keyboard hides the pay button on the small phone.", "小屏手机上键盘挡住了付款按钮。"),
  m("June", ["Tess"], "19:53", "The button moves above the keyboard with the one page. Please look again then.", "合成一页后按钮会在键盘上方。到时请再看一次。"));

const step = (state, en, zh, who, doing, min) => ({ state, title: [en, zh], who, doing, min });
export const TALK = {
  id: "talk", state: "works", owner: "Lead", time: "03:21", min: 130,
  title: ["Our own chat, 03:13 to 03:21", "我们自己的对话，03:13 到 03:21"],
  goal: ["The app shows evidence, time and causes instead of sentences", "应用显示证据、时间和原因，而不只是句子"],
  steps: [
    step("works", "A thread's committed files, with lines added and removed", "thread 里已提交的文件，带增减行数", "June", ["Editing changes.rs", "正在改 changes.rs"], 8),
    step("works", "Done comes with proof", "完成时附上证据", "Theo", ["Testing branch.rs", "正在测试 branch.rs"], 9),
    step("works", "One Pause button for the whole team", "一个按钮暂停全队", "Otto", ["Editing places.rs", "正在改 places.rs"], 14),
    step("works", "What each member does right now", "每个成员现在在做什么", "Hugo", ["Running the checks", "正在跑检查"], 11),
    step("works", "A stopped turn says where it stopped", "中断的工作说明停在哪里", "Rex", ["Building", "正在构建"], 10),
  ],
  files: [{ kind: "A", path: "crates/quattro/src/branch.rs", add: 212, del: 0 }, { kind: "M", path: "crates/quattro/src/changes.rs", add: 96, del: 31 }],
  chat: [
    m("June", ["Lead"], "03:13", "The part that holds in any layout is ready to merge. A thread's own branch could be missing from the list; that is fixed.", "不受布局影响的部分可以合并了。thread 自己的分支可能不在列表里，这个已修好。"),
    ["Lead", "03:13", ["Wanda looked at the app with fresh eyes: it reports in sentences where a work tool shows evidence, time and causes. All seven points have someone at work. No decision needed.", "Wanda 重新看了一遍应用：它用句子汇报，而工作软件应该显示证据、时间和原因。七点都有人在做，不需要你决定。"]],
    m("Lead", ["Remy"], "03:13", "One line for each thing that happens to a thread, please, and remarks go to their thread.", "thread 的每件事只占一行，过程中的话放到各自的 thread。"),
    m("Lead", ["June", "Theo"], "03:13", "Merged. Yes, please add the committed files. Write it as one function; whoever is first wins.", "已合并。请加上已提交的文件。写成一个函数，谁先写好用谁的。"),
    m("Tess", ["Lead"], "03:13", "Two early findings. A member closed its thread as done while nothing was committed.", "先说两个发现。有成员什么都没提交就把 thread 标成完成。"),
    m("Remy", ["Lead"], "03:13", "The panel clicks through in all its states. Now headquarters.", "面板所有状态都能点了，接下来做总部。"),
    ["you", "03:13", ["Not “front desk”. Headquarters, or lead office?", "不要叫“前台”。总部，还是主管办公室？"]],
    m("Lead", ["Theo", "Tess"], "03:13", "A real case from Tess: the facts must also reach the one who closes, at that moment.", "Tess 遇到的真实情况：关闭的那一刻，事实也要告诉关闭的人。"),
    ["Lead", "03:14", ["“Headquarters” is right, “HQ” for short. From now on we use it everywhere: in the app, in the members' instructions and in what I write.", "用“总部”，英文 Headquarters，简称 HQ。应用、成员说明和我写的内容都会统一。"]],
    m("Lead", ["Remy"], "03:14", "The same for your pages. One result with all of it is fine.", "你的页面也这样改。一次交齐就行。"),
    m("Nils", ["Lead"], "03:14", "I have the lost messages on Windows. I finish the open change first.", "Windows 上丢消息的问题我来。我先做完手上的改动。"),
    m("Theo", ["June"], "03:14", "I write it now and you use mine: one function in branch.rs, committed work only.", "我现在写，你用我的：branch.rs 里一个函数，只算已提交的。"),
    m("June", ["Theo"], "03:14", "I am writing the function now, in changes.rs. Please call it instead of writing one.", "我正在 changes.rs 里写这个函数。请直接调用，不用另写。"),
    m("June", ["Theo"], "03:14", "Our messages crossed. Yours wins, I write no second one. I need the commit where the branch began.", "我们的消息撞上了。用你的，我不另写。我还需要分支起点的那个提交。"),
    m("Hugo", ["Otto"], "03:15", "One shared spot: I remove the stop after 100 turns. I leave your Pause alone.", "有一处我们都会改：我去掉 100 轮后的停止，不动你的暂停。"),
    m("Otto", ["Hugo"], "03:16", "Pause keeps its state in a table of its own. You can remove the old one too.", "暂停的状态在自己的表里。旧的你也可以删掉。"),
    m("Otto", ["Rex"], "03:18", "Your notice fits. Please write the time as “2 h 10 min”, not in seconds.", "你的提示可以用。时间请写成“2 小时 10 分”，不要用秒。"),
    m("June", ["Theo"], "03:19", "I read your file, it is exactly what I need. Send me the commit when its tests pass.", "看过你的文件，正是我要的。测试通过后把提交发给我。"),
    m("Rex", ["Otto"], "03:19", "It is ready to take. The pause gives hours and minutes in both languages.", "可以拿去用了。暂停时间在两种语言里都是小时和分钟。"),
    ["you", "03:20", ["Should messages between agents be folded, or look different from the main ones?", "成员之间的消息要不要折叠，或者和主要消息区分开？"]],
    ["Lead", "03:21", ["Yes, fold them. The chat is your conversation with the team. What members say to each other is evidence: one quiet line at its place, and a click opens it there.", "要折叠。对话是你和团队的。成员之间说的话是记录：在原来的位置占一行，点一下就在那里展开。"]],
  ],
};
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
