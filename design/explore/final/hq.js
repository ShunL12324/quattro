// What headquarters and a thread's brief add to data.js, and the two other sizes of a project.
import { HEAD, JOB, mainChat, threads } from "./data.js";

const by = (id) => threads.find((t) => t.id === id);

// ---- the brief on top of a thread. from: "hq" filled it in, "you" wrote a first message and nothing else
const YOU = {
  checkout: ["19:06", ["One in three customers leaves on the second page of the checkout. Can we put it all on one page?", "三分之一的顾客在结账第二页离开。能不能放到一页？"]],
  refund: ["18:58", ["Customers write to us for every refund. Can they do it themselves?", "每次退款顾客都要写信给我们。能让他们自己退吗？"]],
  gift: ["20:02", ["Customers ask for gift cards before New Year.", "新年前顾客想买礼品卡。"]],
  tax: ["17:02", ["People complain that the price in the cart is higher than in the list.", "有人抱怨购物车里的价格比列表里高。"]],
};
const brief = (id, more) => Object.assign(by(id), { brief: { from: "hq", words: YOU[id], decisions: [], files: [], tasks: [], ...more } });
brief("checkout", {
  done: [["A customer pays without leaving the page", "顾客不离开页面就能付款"], ["It works on a small phone with the keyboard open", "小屏手机弹出键盘时也能用"]],
  decisions: [["No account needed to buy", "不注册也能买"], ["Prices with tax, everywhere", "所有价格都含税"]], files: ["src/pages/Checkout.tsx", "src/cart/store.ts"], tasks: [["Pay with Apple Pay waits for this", "“用 Apple Pay 付款”在等这件事"]],
});
brief("refund", { done: [["A customer refunds an order in under a minute", "顾客一分钟内就能退款"]], decisions: [["Orders up to 180 days old", "只限 180 天内的订单"]], files: ["server/orders.rs"] });
brief("gift", {
  done: [["One can buy a card, send it by mail and pay with it", "可以买卡、用邮件送出、用它付款"], ["Ready before 30 December", "12 月 30 日前可用"]],
  decisions: [["Prices with tax, everywhere", "所有价格都含税"]], files: ["server/orders.rs", "src/cart/store.ts"], tasks: [["Checkout on one page changes the cart too", "“一页完成结账”也在改购物车"]],
});
brief("tax", { done: [["List, cart and mail show the same price", "列表、购物车和邮件价格一致"]], files: ["src/parts/Price.tsx"] });
by("db").brief = { from: "you", words: by("db").chat[0].slice(1), done: [], decisions: [], files: [], tasks: [] };
by("gift").chat = [["Hugo", "20:03", ["I have it. I read how orders work first, then I cut it into steps.", "收到。我先看订单怎么运作，再拆成步骤。"]]];

// ---- what happened: one line for each thing that changed for a thread, never what members say while they work
export const LAST = ["18:20", "18:20"];
export const events = [
  ["done", "18:42", "tax"],
  ["began", "19:06", "checkout"],
  ["failed", "19:17", "mail", ["The mail server was away. Rex began again at 19:28", "邮件服务器没有响应。Rex 已在 19:28 重新开始"]],
  ["asks", "19:30", "photo"],
  ["asks", "19:41", "refund"],
];
by("tax").time = "18:42";
by("tax").chat[1][1] = "18:42";
mainChat[1][2] = ["Two threads wait for you: the refunds and the product page. The checkout is ready to try at about 20:20.", "有两个 thread 等你：退款和商品页。结账大约 20:20 可以试。"];
mainChat[3][2] = ["Hugo takes it, in a thread of its own. Your words, the date and the rule about prices are in it.", "交给 Hugo，单独开了 thread。你的原话、日期和价格规则都写进去了。"];
mainChat.push(["event", "20:02", "gift"]);

// ---- a large project: 30 threads, 40 members
const MORE = [
  ["asks", "Close the shop on 1 January, or only slow it down", "1 月 1 日关店，还是只放慢", "Ada", ["Close it for the day, or keep it open with slower mail?", "关一天，还是开着但邮件慢一些？"]],
  ["asks", "One price list for all countries", "所有国家用一份价目表", "Milo", ["Who may change prices from now on?", "以后谁可以改价格？"]],
  ["asks", "Reviews under each product", "每件商品下的评价", "Ines", ["Show reviews without a text too?", "没写文字的评价也显示吗？"]],
  ["works", "Addresses fill themselves in", "地址自动填好", "Noor", ["Editing address.rs", "正在改 address.rs"]],
  ["works", "The shop in Dutch and Polish", "荷兰语和波兰语的商店", "Emil", ["Reading 812 of 1,400 texts", "已看 812 / 1400 条文字"]],
  ["works", "A list of what one looked at", "看过的商品列表", "Suki", ["Writing recent.ts", "正在写 recent.ts"]],
  ["works", "Parcels show where they are", "包裹显示到了哪里", "Pavel", ["Running the parcel tests", "正在跑包裹测试"]],
  ["works", "Less waste in the photo store", "照片存储少占地方", "Lena", ["Reading 40 of 96 folders", "已看 40 / 96 个文件夹"]],
  ["works", "Say when something is back in stock", "到货时通知顾客", "Juno", ["Editing stock.rs", "正在改 stock.rs"]],
  ["works", "The invoice as one page", "发票放到一页", "Arlo", ["Drawing the invoice", "正在画发票"]],
  ["waits", "Take the old database down", "停掉旧数据库", "Rex", "db"],
  ["waits", "Refund part of an order", "只退一部分订单", "Kai", "refund"],
  ["idle", "The help page still shows the old menu", "帮助页还是旧菜单", null],
  ["done", "Orders print on one sheet", "订单打印成一张", "Bram", ""],
  ["done", "The footer has the right year", "页脚年份正确", "Yuki", ""],
];
const spare = ["finn", "echo", "iris", "kite", "lumi", "mira", "moss", "nova", "opus", "pip", "sage", "vic", "wren", "zara", "astra", "carbon"];
const small = [["Lead", "Lead"], ["Kai", "Backend"], ["June", "Frontend"]];
const NAMES = ["Ada", "Milo", "Ines", "Noor", "Emil", "Suki", "Pavel", "Lena", "Juno", "Arlo", "Bram", "Yuki", "Cleo", "Dario", "Edda", "Fritz", "Greta", "Hana", "Ivo", "Jana", "Karim", "Lotte", "Mats", "Nadia", "Oskar", "Pia", "Runa", "Sven"];
const JOBS = Object.values(JOB).slice(1);
const extra = MORE.map(([state, en, zh, owner, x], i) => ({
  id: `m${i}`, state, owner, time: `19:${String(40 - i).padStart(2, "0")}`, min: 6 + i * 4, title: [en, zh], goal: [en, zh], result: [en, zh], passed: [["Types", "类型"]], untried: [],
  ...(state === "asks" ? { ask: { text: x, who: owner, holds: 1, choices: [["Yes", "是"], ["No", "否"]] } } : state === "waits" ? { after: x } : {}),
  steps: state === "works" ? [{ state: "works", title: [en, zh], who: owner, doing: x, min: 5 + i }, { state: "next", title: ["Try it on a phone", "在手机上试"], who: owner, why: ["Next", "下一步"] }] : [],
  files: state === "done" ? [{ kind: "M", path: `src/${i}.ts`, add: 12, del: 3 }] : [], chat: [[owner ?? "Lead", `19:${40 - i}`, state === "asks" ? null : [en, zh]]],
}));

const all = [...threads], heads = { ...HEAD };
const alone = { ...by("checkout"), id: "only", steps: by("checkout").steps.filter((s) => ["June", "Kai"].includes(s.who)), files: by("checkout").files.map((f) => ({ ...f, also: undefined })) };
/** 0 usual, 1 large, -1 small. threads and HEAD are changed in place: every part reads them. */
export function size(n) {
  threads.splice(0, threads.length, ...(n > 0 ? [...all, ...extra] : n < 0 ? [alone] : all));
  for (const k of Object.keys(HEAD)) delete HEAD[k];
  if (n < 0) for (const [k] of small) HEAD[k] = heads[k];
  else Object.assign(HEAD, heads);
  if (n > 0) NAMES.forEach((k, i) => { HEAD[k] = spare[i % spare.length]; JOB[k] = JOBS[i % JOBS.length]; });
}
export const smallChat = [["you", "19:05", YOU.checkout[1]], ["Lead", "19:06", ["June takes it, in a thread of its own. Kai helps with the cart.", "交给 June，单独开了 thread。Kai 帮忙做购物车。"]], ["event", "19:06", "only"]];
