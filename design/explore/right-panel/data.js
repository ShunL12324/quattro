// Made-up work of a made-up shop. Every text is [English, Chinese]; a plain string is the same in both.
export const JOB = {
  Lead: ["Lead", "主管"], Kai: ["Backend", "后端"], June: ["Frontend", "前端"], Otto: ["Checks", "检查"], Tess: ["Testing", "测试"], Stella: ["Design", "设计"],
  Remy: ["Product", "产品"], Hugo: ["Engineer", "工程师"], Theo: ["Media", "媒体"], Rex: ["Servers", "服务器"], Nils: ["Data", "数据"], Wanda: ["Review", "审阅"],
};
export const HEAD = { Lead: "lin", Kai: "yan", June: "bo", Otto: "dawei", Tess: "fang", Stella: "xiaoyu", Remy: "hao", Hugo: "jun", Theo: "rui", Rex: "chen", Nils: "mei", Wanda: "tao" };

const works = (title, who, doing, min) => ({ state: "works", title, who, doing, min });
const next = (title, who, why) => ({ state: "next", title, who, why });
// proof: files it changed, checks that passed on exactly those files, what nobody tried
const done = (title, who, files = [], passed = [], untried = []) => ({ state: "done", title, who, files, passed, untried });
const file = (kind, path, add, del, also) => ({ kind, path, add, del, also });

const TYPES = ["Types", "类型"], UNIT = ["Unit tests, 212", "单元测试 212 项"], BUILD = ["Build", "构建"];
const address = file("A", "src/checkout/Address.tsx", 118, 0), store = file("M", "src/cart/store.ts", 31, 8, "pay");

export const threads = [
  {
    id: "refund", state: "asks", owner: "Kai", time: "19:41", min: 14,
    title: ["Refunds from the order page", "在订单页退款"],
    goal: ["A customer gets the money back without writing to us", "顾客不用写信就能拿回钱"],
    ask: { text: ["Refund to the card, or as shop credit?", "退回银行卡，还是退成店内余额？"], who: "Kai", holds: 2,
      choices: [["To the card", "退回银行卡"], ["As shop credit", "退成店内余额"]] },
    steps: [
      works(["Show what can be refunded in an order", "在订单里显示哪些可以退"], "June", ["Editing Order.tsx", "正在改 Order.tsx"], 9),
      next(["Send the money back", "把钱退回去"], "Kai", ["Waits for your answer", "等你的回答"]),
      next(["Tell the customer by mail", "发邮件告诉顾客"], "Rex", ["Waits for your answer", "等你的回答"]),
      done(["Read how the payment service refunds", "弄清支付服务怎样退款"], "Hugo"),
      done(["Keep a record of each refund", "记录每一笔退款"], "Kai", [file("A", "server/refunds.rs", 164, 0), file("M", "server/orders.rs", 22, 5)], [TYPES, UNIT], [["Two refunds at the same moment", "同一时刻退两笔"]]),
    ],
    files: [file("A", "server/refunds.rs", 164, 0), file("M", "server/orders.rs", 22, 5), file("M", "src/pages/Order.tsx", 47, 11), file("M", "locales/en.json", 9, 0, "checkout")],
    chat: [
      ["you", "18:58", ["Customers write to us for every refund. Can they do it themselves?", "每次退款顾客都要写信给我们。能让他们自己退吗？"]],
      ["Kai", "19:12", ["Yes. The payment service can do it for orders up to 180 days old.", "可以。支付服务支持 180 天内的订单。"]],
      ["Kai", "19:41", null],
    ],
  },
  {
    id: "photo", state: "asks", owner: "Stella", time: "19:30", min: 25,
    title: ["A new look for the product page", "商品页的新样子"],
    goal: ["The product is what one sees first", "一眼先看到商品"],
    ask: { text: ["One large picture, or four small ones?", "一张大图，还是四张小图？"], who: "Stella", holds: 1, choices: [["One large picture", "一张大图"], ["Four small ones", "四张小图"]] },
    steps: [
      next(["Build the page", "做出页面"], "June", ["Waits for your answer", "等你的回答"]),
      done(["Collect how other shops do it", "看看别的商店怎么做"], "Remy"),
      done(["Draw two versions", "画两个版本"], "Stella", [file("A", "design/product.html", 240, 0)], [], [["On a phone", "在手机上"]]),
    ],
    files: [file("A", "design/product.html", 240, 0)],
    chat: [["you", "18:20", ["The product page looks crowded.", "商品页看起来很挤。"]], ["Stella", "19:30", null]],
  },
  {
    id: "checkout", state: "works", owner: "June", time: "19:58", min: 52,
    title: ["Checkout on one page", "一页完成结账"],
    goal: ["One page instead of three, so that fewer customers leave before they pay", "三页并成一页，让更少的顾客在付款前离开"],
    steps: [
      works(["Put address, delivery and payment on one page", "把地址、配送和付款放到一页"], "June", ["Editing Checkout.tsx", "正在改 Checkout.tsx"], 18),
      works(["Tests for declined and expired cards", "测试被拒和过期的银行卡"], "Otto", ["Running the card tests", "正在跑银行卡测试"], 6),
      works(["Go through the whole checkout on a small phone, with the keyboard open", "在小屏手机上、键盘弹出时走完整个结账"], "Tess", ["Opening the cart", "正在打开购物车"], 2),
      next(["Pictures of every step, before and after, on a phone and on a desktop", "每一步改前改后的截图，手机和电脑都要"], "Remy", ["Waits for the one page", "等合成一页"]),
      done(["Find where customers leave", "找出顾客在哪里离开"], "Hugo"),
      done(["Move the address form into its own part", "把地址表单拆成单独的部分"], "June", [address, file("M", "src/styles/checkout.css", 64, 12)], [TYPES, UNIT, BUILD], [["Safari", "Safari"], ["Addresses outside Europe", "欧洲以外的地址"]]),
      done(["Keep the cart when the page reloads", "刷新页面后保留购物车"], "Kai", [store], [TYPES, UNIT]),
    ],
    files: [
      file("M", "src/pages/Checkout.tsx", 214, 96), address, file("A", "src/checkout/Payment.tsx", 142, 0), store, file("M", "src/styles/checkout.css", 64, 12),
      file("A", "tests/cards.test.ts", 88, 0), file("D", "src/pages/CheckoutStep2.tsx", 0, 173), file("M", "locales/en.json", 12, 4, "refund"),
    ],
    chat: [
      ["you", "19:06", ["One in three customers leaves on the second page of the checkout. Can we put it all on one page?", "三分之一的顾客在结账第二页离开。能不能放到一页？"]],
      ["June", "19:12", ["Yes. Address, delivery and payment fit on one page. Otto tests the cards, Tess goes through it on a phone.", "可以。地址、配送和付款放得下一页。Otto 测银行卡，Tess 在手机上走一遍。"]],
      ["June", "19:58", ["The address form is its own part now and the cart survives a reload. The one page is next, ready to try at about 20:20.", "地址表单已经拆开，刷新也不会丢购物车。接下来合成一页，大约 20:20 可以试。"]],
    ],
  },
  {
    id: "db", state: "works", owner: "Lead", time: "19:57", min: 96,
    title: ["Move the shop to the new database", "把商店搬到新数据库"],
    goal: ["The new database takes over on Monday, without a minute offline", "周一换成新数据库，一分钟也不停"],
    steps: [
      works(["Plan the order of the tables", "排好各张表的先后"], "Lead", ["Reading schema.sql", "正在看 schema.sql"], 4),
      works(["Orders and refunds", "订单和退款"], "Kai", ["Editing orders.rs", "正在改 orders.rs"], 31),
      works(["Pages that read prices", "读取价格的页面"], "June", ["Editing Price.tsx", "正在改 Price.tsx"], 12),
      works(["Compare both databases row by row", "逐行比对两个数据库"], "Otto", ["Running compare --all", "正在跑 compare --all"], 22),
      works(["Try a day of real orders on the copy", "用副本试一天的真实订单"], "Tess", ["Opening the test shop", "正在打开测试商店"], 7),
      works(["A page that says how far the move is", "显示搬迁进度的页面"], "Stella", ["Writing move.html", "正在写 move.html"], 15),
      works(["What customers see if it stops half way", "中途停下时顾客看到什么"], "Remy", ["Writing notes", "正在写说明"], 9),
      works(["Customers and addresses", "顾客和地址"], "Hugo", ["Editing customers.rs", "正在改 customers.rs"], 27),
      works(["Pictures and their sizes", "图片和尺寸"], "Theo", ["Copying 14 of 31 GB", "已复制 14 / 31 GB"], 48),
      works(["A second server that can take over at once", "随时能接手的第二台服务器"], "Rex", ["Starting shop-2", "正在启动 shop-2"], 5),
      works(["Numbers of the last three years", "过去三年的数据"], "Nils", ["Running import 2024", "正在导入 2024 年"], 38),
      works(["Read every change once more", "把每处改动再看一遍"], "Wanda", ["Reading orders.rs", "正在看 orders.rs"], 3),
      next(["Switch the shop over", "把商店切过去"], "Rex", ["Waits for the comparison", "等比对结果"]),
      next(["Keep the old database for a week", "旧数据库留一周"], "Rex", ["Waits for the switch", "等切换"]),
      ...["Choose the database", "Copy the tables", "Users and roles", "Stock counts", "Search index", "Coupons", "Mail queue", "Backups every hour"].map((x, i) =>
        done([x, ["选定数据库", "复制表结构", "用户和权限", "库存数量", "搜索索引", "优惠券", "邮件队列", "每小时备份"][i]], ["Lead", "Kai", "Rex", "Nils", "Otto", "Kai", "Rex", "Rex"][i], i ? [file("M", `server/move/${i}.rs`, 40 + i * 7, i * 3)] : [], i ? [TYPES, UNIT] : [])),
    ],
    files: Array.from({ length: 41 }, (_, i) => file("M", ["server/orders.rs", "server/customers.rs", "src/parts/Price.tsx", "server/move/compare.rs", "server/schema.sql", "design/move.html"][i] ?? `server/move/${i}.rs`, 210 - i * 4, 40 - (i % 30), i === 0 ? "refund" : undefined)),
    chat: [["you", "18:22", ["Everyone on the move today, please. It has to be ready on Monday.", "今天所有人都做搬迁，周一必须好。"]], ["Lead", "19:57", ["Twelve steps run at the same time. The comparison decides when we switch, it ends at about 21:00.", "十二步同时在做。什么时候切换看比对结果，大约 21:00 出来。"]]],
  },
  {
    id: "search", state: "works", owner: "Otto", time: "19:52", min: 33,
    title: ["Search answers before the customer stops typing", "顾客还没打完字，搜索就有结果"], goal: ["Results in a tenth of a second", "十分之一秒内出结果"],
    steps: [works(["Keep the last searches in memory", "把最近的搜索放在内存里"], "Hugo", ["Editing search.rs", "正在改 search.rs"], 11), next(["Measure with ten thousand products", "用一万件商品测速度"], "Otto", ["Next", "下一步"]), done(["Find what is slow", "找出慢在哪里"], "Otto")],
    files: [file("M", "server/search.rs", 73, 20)], chat: [["Otto", "19:52", ["The slow part is the first letter. Hugo keeps those answers in memory.", "慢在第一个字母。Hugo 把这些结果放进内存。"]]],
  },
  {
    id: "mail", state: "works", owner: "Rex", time: "19:49", min: 21,
    title: ["Send order mails again after the mail server was away", "邮件服务器恢复后补发订单邮件"], goal: ["No order without its mail", "每张订单都有邮件"],
    steps: [works(["Send the 214 missing mails", "补发 214 封邮件"], "Rex", ["Sent 120 of 214", "已发 120 / 214"], 8), done(["Find the orders without a mail", "找出没有邮件的订单"], "Nils"), done(["Try again by itself next time", "以后自动重试"], "Rex", [file("M", "server/mail.rs", 38, 6)], [TYPES, UNIT], [["A mail server that is away for a day", "邮件服务器停一整天"]])],
    files: [file("M", "server/mail.rs", 38, 6)], chat: [["Rex", "19:49", ["120 of 214 are out. Nobody gets one twice.", "214 封已发 120 封，不会重复。"]]],
  },
  {
    id: "slow", state: "works", owner: "Theo", time: "19:44", min: 40,
    title: ["Photos load on a slow phone", "慢速手机上也能看到照片"], goal: ["The first photo in one second", "一秒内看到第一张照片"],
    steps: [works(["Three sizes of each photo", "每张照片三种尺寸"], "Theo", ["Made 300 of 900", "已完成 300 / 900"], 14), done(["Measure today's speed", "量现在的速度"], "Tess")],
    files: [file("A", "server/photos.rs", 91, 0)], chat: [["Theo", "19:44", ["300 of 900 photos are ready.", "900 张照片已完成 300 张。"]]],
  },
  {
    id: "pay", state: "waits", owner: "Kai", time: "19:20", min: 0,
    title: ["Pay with Apple Pay", "用 Apple Pay 付款"], goal: ["Pay with one look at the phone", "看一眼手机就付完款"], after: "checkout",
    steps: [next(["The button on the one page", "在合并后的页面上加按钮"], "June", ["Waits for Checkout on one page", "等“一页完成结账”"]), done(["Open the account", "开通账户"], "Kai")],
    files: [file("M", "src/cart/store.ts", 14, 2, "checkout")], chat: [["Kai", "19:20", ["The account is open. The button goes on the new page, so I begin when that is done.", "账户已开通。按钮要放在新页面上，等它做完我再开始。"]]],
  },
  {
    id: "gift", state: "new", owner: "Hugo", time: "20:02", min: 0, doing: ["Reading how orders work", "正在看订单怎么运作"],
    title: ["Gift cards", "礼品卡"], goal: ["Customers can buy a gift card and pay with it", "顾客可以买礼品卡，也能用它付款"], steps: [], files: [],
    chat: [["you", "20:02", ["Customers ask for gift cards before New Year. They should be able to buy one and pay with it.", "新年前顾客想买礼品卡。要能买，也能用它付款。"]]],
  },
  {
    id: "cert", state: "idle", owner: null, time: "17:10", min: 0,
    title: ["Renew the certificate before 1 February", "2 月 1 日前续签证书"], goal: ["The shop stays safe to open", "商店能一直安全打开"], steps: [], files: [],
    chat: [["Lead", "17:10", ["The certificate ends on 1 February. Nobody has begun yet.", "证书 2 月 1 日到期，还没人开始。"]]],
  },
  {
    id: "tax", state: "done", owner: "Kai", time: "18:14", min: 70,
    title: ["Prices with tax", "含税价格"], goal: ["Customers see what they pay", "顾客看到实际要付的钱"], result: ["Every price shows with tax: in the list, in the cart and in the mail", "列表、购物车和邮件里的价格都含税"],
    passed: [TYPES, ["Unit tests, 218", "单元测试 218 项"], BUILD, ["Three countries by hand, Tess", "Tess 手动试了三个国家"]], untried: [["Orders made before today", "今天之前的订单"]],
    steps: [
      done(["Ask for the tax of each country", "取得各国税率"], "Kai", [file("A", "server/tax.rs", 96, 0)], [TYPES, UNIT]),
      done(["Show it in the list and the cart", "在列表和购物车里显示"], "June", [file("M", "src/parts/Price.tsx", 28, 9), file("M", "src/pages/Cart.tsx", 17, 4)], [TYPES, UNIT, BUILD]),
      done(["Show it in the mail", "在邮件里显示"], "Rex", [file("M", "server/mail.rs", 12, 3)], [TYPES, UNIT]),
      done(["Try three countries", "试三个国家"], "Tess", [], [["By hand", "手动"]], [["Orders made before today", "今天之前的订单"]]),
    ],
    files: [file("A", "server/tax.rs", 96, 0), file("M", "src/parts/Price.tsx", 28, 9), file("M", "src/pages/Cart.tsx", 17, 4), file("M", "server/mail.rs", 12, 3)],
    chat: [["you", "17:02", ["People complain that the price in the cart is higher than in the list.", "有人抱怨购物车里的价格比列表里高。"]], ["Kai", "18:14", ["Done. Every price shows with tax now, in the list, the cart and the mail.", "完成了。列表、购物车和邮件里的价格都含税。"]]],
  },
  ...[["empty", ["A drawing for the empty cart", "空购物车的插图"], "Stella", "16:40"], ["stock", ["Stock no longer drops below zero", "库存不会再变成负数"], "Nils", "15:22"], ["code", ["Sign in with a code instead of a password", "用验证码代替密码登录"], "Kai", "14:05"], ["start", ["A faster start page", "更快的首页"], "Theo", "11:48"]].map(([id, title, owner, time]) => ({
    id, state: "done", owner, time, min: 45, title, goal: title, result: title, passed: [TYPES, UNIT], untried: [],
    steps: [done(title, owner, [file("M", `src/${id}.ts`, 32, 7)], [TYPES, UNIT])], files: [file("M", `src/${id}.ts`, 32, 7)], chat: [[owner, time, ["Done.", "完成了。"]]],
  })),
];

export const mainChat = [
  ["you", "20:01", ["What is open today?", "今天还有什么没做完？"]],
  ["Lead", "20:01", ["Two threads wait for you: the refunds and the product page. Five are in progress, the checkout is ready to try at about 20:20.", "有两个 thread 等你：退款和商品页。五个进行中，结账大约 20:20 可以试。"]],
  ["you", "20:02", ["Customers ask for gift cards before New Year.", "新年前顾客想买礼品卡。"]],
  ["Lead", "20:02", ["Hugo has it, in its own thread: Gift cards.", "Hugo 在做，已单独开了 thread：礼品卡。"]],
];

// a project whose switch is off: cards with their parts
const t = (id) => threads.find((x) => x.id === id);
export const cards = {
  asks: [{ title: t("refund").title, ask: t("refund").ask, owner: "Kai", min: 14 }],
  works: [
    { ...works(t("checkout").title, "June", ["Editing Checkout.tsx", "正在改 Checkout.tsx"], 18), parts: t("checkout").steps.slice(0, 4), done: 3, total: 7 },
    { ...works(t("search").title, "Otto", ["Running the speed test", "正在测速度"], 11) },
    { ...works(t("mail").title, "Rex", ["Sent 120 of 214", "已发 120 / 214"], 8) },
    { ...works(t("slow").title, "Theo", ["Made 300 of 900", "已完成 300 / 900"], 14) },
  ],
  next: [next(["Weekly numbers for the shop owner in one mail", "每周数据合成一封邮件"], "Nils", ["Next", "下一步"]), next(t("pay").title, "Kai", ["Waits for Checkout on one page", "等“一页完成结账”"]), next(t("cert").title, null, ["Nobody has it", "还没人负责"])],
  done: [
    [["Today", "今天"], 12, [...t("tax").steps, ...t("checkout").steps.filter((s) => s.state === "done")]],
    [["Yesterday", "昨天"], 31, t("db").steps.filter((s) => s.state === "done").slice(0, 5)],
    [["Earlier", "更早"], 257, t("db").steps.filter((s) => s.state === "done").slice(5)],
  ],
};

export const project = {
  files: [["src", 1], ["src/checkout", 2], ["src/checkout/Address.tsx", 3], ["src/checkout/Payment.tsx", 3], ["src/pages", 2], ["src/pages/Checkout.tsx", 3], ["server", 1], ["server/orders.rs", 2], ["server/refunds.rs", 2], ["README.md", 1]],
  commits: [
    [["Every price shows with tax", "价格都含税"], "Kai", "18:12"], [["The mail shows the tax", "邮件里显示税"], "Rex", "17:55"], [["The list and the cart show the tax", "列表和购物车显示税"], "June", "17:40"],
    [["The tax of each country", "各国税率"], "Kai", "17:21"], [["A drawing for the empty cart", "空购物车的插图"], "Stella", "16:38"], [["Stock no longer drops below zero", "库存不会再变成负数"], "Nils", "15:20"],
  ],
  library: [
    [["How the shop speaks", "商店的用词"], ["Short sentences, no exclamation marks, prices with tax", "短句，不用感叹号，价格含税"]], [["Which phones we test", "测试用的手机"], ["Three phones, one of them five years old", "三台手机，其中一台用了五年"]],
    [["Payment service", "支付服务"], ["What it can do, its limits, whom to call", "能做什么、有什么限制、找谁"]], [["Rules for a release", "发布规则"], ["Never on a Friday, always with a way back", "周五不发布，随时能退回"]],
  ],
  settings: [[["Name", "名称"], ["Shop", "商店"]], [["Folder", "文件夹"], "~/shop"], [["Lead", "主管"], "Lead"], [["At work at the same time", "同时工作的人数"], "8"], [["A thread is a task", "一个 thread 就是一个任务"], ["On", "开"]]],
};
