// Live states the seed cannot make without running an engine: one member mid-turn (with steps,
// changed files and tokens) and a failed turn's notice. They are laid over the throwaway daemon's
// real answers in the browser, so every other part of the data stays real.
const WORKING = "mira";
/** A finished turn laid under one member message: its run line and unfolded panel. */
const FINISHED = 9002;

/** Words said while working: [member, text], laid under the conversation of a project with threads. */
const ASIDES = [
  ["mira", "先看附件按钮现在放在哪几处。"],
  ["kai", "读了恢复版本的接口，旧版本的顺序是按时间排的。"],
  ["mira", "找到两处，消息菜单里那处只在有附件时出现。"],
  ["mira", "正在改 src/features/library/LibraryTab.tsx，顺手看一下窄窗口里这一行会不会把后面的字挤掉，再跑一遍检查。"],
];

const ago = (s) => new Date(Date.now() - s * 1000).toISOString();

function runningRun(group, member) {
  return {
    id: 9001,
    group_id: group.id,
    member_id: member.id,
    member: member.name,
    engine: member.engine,
    started_at: ago(95),
    ended_at: null,
    status: "running",
    error: null,
    log_path: "",
    steps: 12,
    files: [
      `${group.cwd.replace(/\\/g, "/")}/src/App.tsx`,
      `${group.cwd.replace(/\\/g, "/")}/src/features/library/LibraryTab.tsx`,
    ],
    tokens: { input: 23555, cache_read: 149760, cache_write: 4100, output: 867 },
    context: { used: 33762, size: 258400 },
    recent: [
      { kind: "read", target: "src/features/library/LibraryTab.tsx" },
      { kind: "search", target: "attachments" },
      { kind: "edit", target: "src/App.tsx" },
      { kind: "run", target: "pnpm check" },
    ],
  };
}

/** A project's threads: [title, last line or result, minutes since, its state]. */
const THREADS = [
  [
    "合并被挡住时，按原因告诉我该怎么办",
    "还没合进 evening：项目文件夹里有没提交的改动。",
    4,
    { waiting: 1, at_work: ["stella"] },
  ],
  ["Mac 上关掉窗口后，后台要不要继续跑", "关掉窗口以后，后台要继续跑吗？", 60, { waiting: 2 }],
  ["设置页的字号改了要立刻看到效果", "正在看改字号时哪些地方没跟着变。", 2, { at_work: ["iris", "mira"] }],
  [
    "A thread with a long English title that has to be cut at the end",
    "Waiting for the build.",
    9,
    { waited_for: ["kai"] },
  ],
  ["微信里引用一句话，能认出是哪件事吗", "原因查到了，先记在这里。", 180, {}],
  ["升级到一半断网，下次打开会怎样", "装到一半的包会重新下载，不用管。", 300, {}],
  ["升级包的签名在哪里查", "写在资料库里了。", 200, { origin: { thread: 106, message: 101_061 } }],
  ...["每件事用自己的分支", "掉线后自动重连", "改动面板里大文件打开很慢", "深色主题下链接看不清"].map((title, i) => [
    title,
    "做完了，合进主分支。",
    400 + i * 90,
    { done: true, ...(i === 1 && { merged_into: 104 }) },
  ]),
  ...["搜索结果按时间排", "图片附件点开能放大", "定时唤醒错过后补上", "成员头像换成新的一套"].map((title, i) => [
    title,
    "查过，不用改。",
    1500 + i * 90,
    { done: true },
  ]),
];
export const THREAD_IDS = { needs: 101, busy: 103, large: 104, still: 105, idle: 106, long: 107, done: 108 };

function threadsOf(project) {
  return THREADS.map(([title, text, minutes, { done, ...state }], i) => ({
    ...project,
    id: 101 + i,
    project: project.id,
    name: `${project.name} · ${title}`,
    title,
    threads: false,
    created_at: ago(200_000),
    last_at: ago(minutes * 60),
    last_message_id: 0,
    last_mention_id: 0,
    unread_ids: [],
    waiting: 0,
    last_line: { who: "lead", text },
    at_work: [],
    waited_for: [],
    ...(done && { closed_at: ago(minutes * 60), result: text }),
    ...state,
  }));
}

/** The same threads as tasks (`tasks: true`): each with a goal, an owner, a state and steps. */
const workOf = (g) => {
  const waitsBusy = g.id === 104 ? [THREAD_IDS.busy] : [];
  const steps =
    g.id === THREAD_IDS.busy
      ? { done: 6, total: 12 }
      : g.id === THREAD_IDS.needs
        ? { done: 2, total: 7 }
        : g.id === THREAD_IDS.large
          ? { done: 10, total: 22 }
          : g.id === THREAD_IDS.idle
            ? { done: 4, total: 4 }
            : g.id === THREAD_IDS.long
              ? { done: 6, total: 19 }
              : { done: 1, total: 4 };
  return {
    goal:
      g.id === THREAD_IDS.still
        ? ""
        : g.id === THREAD_IDS.busy
          ? "字号改完立刻在聊天区、代码块与窄侧栏生效，无需重启"
          : "说清楚被挡住的原因，一次点击就能继续",
    owner: g.at_work[0] ?? (g.id === 106 ? "stella" : "kai"),
    state: g.closed_at
      ? "done"
      : g.waiting
        ? "asks"
        : g.at_work.length
          ? "working"
          : g.waited_for.length
            ? "waits"
            : "idle",
    since: g.last_at,
    note: g.at_work.length ? { who: g.at_work[0], text: "合并前先看谁改了同一个文件", at: g.last_at } : null,
    steps,
    after: waitsBusy,
    waiting_on: waitsBusy,
  };
};
const cardOf = (g, id, title, status, extra = {}) => ({
  id,
  group_id: g.id,
  parent: null,
  title,
  body: "",
  status,
  flags: [],
  assignee: null,
  created_by: "lead",
  created_at: g.created_at,
  updated_at: g.last_at,
  after: [],
  waiting_on: [],
  children: [],
  asks: null,
  open: null,
  ...extra,
});
/** The shape of a real thread: six tasks done, two at work, then a long way with few branches. */
const LONG = [
  ["Review the wording of the order page on phones", []],
  ["Review the wording of the order page on tablets", []],
  ["Review what customers ask support after paying", []],
  ["Review the wording of all emails we send", []],
  ["Compare the four reviews and name the main faults", [1, 2, 3, 4]],
  ["Check the draft report against the real pages", [5]],
  ["A paid order no longer shows the price of another one", [6]],
  ["A moved order keeps its earlier messages and receipts", [6]],
  ["Links in emails lead to the right order", [7]],
  ["The app shows an order the same way everywhere", [8]],
  ["One answer to how an order stands", [9, 10]],
  ["A finished order leaves nothing behind", [10]],
  ["Each kind of reminder has one place where it is set", [11, 12]],
  ["A customer's settings are read in one place", [13]],
  ["Statistics take their numbers from one source", [13]],
  ["A check that the app and the shop agree", [14, 15]],
  ["What nobody uses is taken out", [16]],
  ["The finished code is checked by somebody else", [17]],
  ["The whole is tried in the real shop", [18]],
];
const stepsOf = (g, cards) => {
  if (g.id === THREAD_IDS.long)
    return LONG.map(([title, from], i) => {
      const [after, status] = [from.map((n) => 9700 + n), i < 6 ? "done" : i < 8 ? "doing" : "todo"];
      return cardOf(g, 9701 + i, title, status, {
        assignee: ["kai", "mira", "rex", "stella"][i % 4],
        ...{ after, waiting_on: status === "todo" ? after : [] },
      });
    });
  if (g.id === THREAD_IDS.busy) {
    return [
      cardOf(g, 9100, "字体字号准备阶段", "done", { children: [9101, 9102, 9103] }),
      cardOf(g, 9101, "梳理设置页与聊天区共用的字号基准", "done", { parent: 9100, assignee: "stella" }),
      cardOf(g, 9102, "核对深浅主题下 12/14/16 三档字号与行高对比", "done", {
        parent: 9100,
        assignee: "iris",
        after: [9101],
      }),
      cardOf(g, 9103, "清理写死像素字号的旧样式规则与遗留覆写", "done", {
        parent: 9100,
        assignee: "mira",
        after: [9102],
      }),
      cardOf(g, 9110, "侧栏与表格字号兼容", "done", { children: [9111, 9112, 9113] }),
      cardOf(g, 9111, "梳理窄侧栏与表格头部的字号断点", "done", { parent: 9110, assignee: "kai" }),
      cardOf(g, 9112, "同步代码块与行内徽章的相对行高", "done", {
        parent: 9110,
        assignee: "otto",
        after: [9111],
      }),
      cardOf(g, 9113, "移除旧主题下硬编码的标题截断高度", "done", {
        parent: 9110,
        assignee: "vic",
        after: [9112],
      }),
      cardOf(g, 9104, "确认窄面板 16px 字号是否允许任务标题折行", "doing", {
        assignee: "iris",
        after: [9103],
        flags: ["needs"],
        asks: 100_000 + g.id * 10 + 2,
      }),
      cardOf(
        g,
        9105,
        "Verify immediate font-size preference updates across compact narrow right panels and virtualized chat rows",
        "doing",
        {
          assignee: "mira",
          after: [9103, 9113],
          checkpoints: [
            { text: "Compact 389px panel wraps cleanly", done: true, at: g.last_at },
            { text: "Virtualized stream keeps scroll anchor", done: false, at: null },
          ],
        },
      ),
      cardOf(g, 9106, "排查旧版 WebView2 字体回退导致的度量抖动", "doing", {
        assignee: "rex",
        after: [9113],
        flags: ["blocked"],
        open: {
          kind: "problem",
          by: "rex",
          message: 2,
          at: g.last_at,
          text: "旧版系统缺少 CJK 回退字体，窄侧栏测宽偶发偏移",
        },
      }),
      cardOf(g, 9107, "核对设置页切换字号后的窄面板与聊天区对齐", "todo", {
        assignee: "kai",
        after: [9104, 9105],
        waiting_on: [9104, 9105],
      }),
      cardOf(g, 9108, "补充字号档位回归截图与深浅主题无障碍验证", "todo", {
        assignee: "tess",
        after: [9105, 9106],
        waiting_on: [9105, 9106],
      }),
      cardOf(g, 9109, "合并发版前在 960×600 和 1440×900 两个窗口尺寸跑完端到端回归", "todo", {
        assignee: "lead",
        after: [9107, 9108],
        waiting_on: [9107, 9108],
      }),
    ];
  }
  if (g.id === THREAD_IDS.needs) {
    return [
      cardOf(g, 9201, "归类常见的 git merge 冲突与未提交改动原因", "done", { assignee: "kai" }),
      cardOf(g, 9202, "记录被挡住时的仓库路径、未提交文件清单与分支名", "done", {
        assignee: "rex",
        after: [9201],
      }),
      cardOf(g, 9203, "把冲突原因和推荐操作拆成前端可读的错误码", "doing", {
        assignee: "kai",
        after: [9202],
        open: { kind: "finished", by: "kai", message: 1, at: g.last_at },
      }),
      cardOf(g, 9204, "确认遇到未提交改动时默认先提交还是暂存后再合并", "doing", {
        assignee: "lead",
        after: [9202],
        flags: ["needs"],
        asks: 100_000 + g.id * 10 + 2,
      }),
      cardOf(g, 9205, "补齐 submodule 与被锁定文件的冲突检测", "doing", {
        assignee: "rex",
        after: [9202],
        flags: ["blocked"],
        open: {
          kind: "problem",
          by: "rex",
          message: 2,
          at: g.last_at,
          text: "Windows 下含中文路径的 submodule 状态输出被截断，拿不到完整文件名",
        },
      }),
      cardOf(g, 9206, "撰写合并失败提示框里的高可读短文案与次要按钮说明", "todo", {
        assignee: "otto",
        after: [9203, 9204],
        waiting_on: [9203, 9204],
      }),
      cardOf(g, 9207, "在真实隔离仓库上验证未提交改动、文件冲突和权限不足三种拦截", "todo", {
        assignee: "tess",
        after: [9204, 9205, 9206],
        waiting_on: [9204, 9205, 9206],
      }),
    ];
  }
  if (g.id === THREAD_IDS.large) {
    return [
      cardOf(g, 9400, "Build graph foundation", "done", { children: [9401, 9402, 9403] }),
      cardOf(g, 9401, "Audit crate dependency cycles across workspace members", "done", {
        parent: 9400,
        assignee: "stella",
      }),
      cardOf(g, 9402, "Cache incremental cargo metadata across worktrees", "done", {
        parent: 9400,
        assignee: "kai",
        after: [9401],
      }),
      cardOf(g, 9403, "Stabilize deterministic target fingerprints for CI", "done", {
        parent: 9400,
        assignee: "mira",
        after: [9402],
      }),
      cardOf(g, 9410, "Asset pipeline preparation", "done", { children: [9411, 9412, 9413] }),
      cardOf(g, 9411, "Deduplicate shared WebGL textures and icons", "done", {
        parent: 9410,
        assignee: "iris",
      }),
      cardOf(g, 9412, "Verify reproducible Vite chunk hashes across OSes", "done", {
        parent: 9410,
        assignee: "rex",
        after: [9411],
      }),
      cardOf(g, 9413, "Trim unused locale bundles from desktop output", "done", {
        parent: 9410,
        assignee: "otto",
        after: [9412],
      }),
      cardOf(g, 9420, "Signing and packaging setup", "done", { children: [9421, 9422, 9423, 9424] }),
      cardOf(g, 9421, "Pin Windows NSIS template and checksum rules", "done", {
        parent: 9420,
        assignee: "vic",
      }),
      cardOf(g, 9422, "Validate macOS hardened runtime entitlements", "done", {
        parent: 9420,
        assignee: "tess",
        after: [9421],
      }),
      cardOf(g, 9423, "Verify updater manifest signature round-trip", "done", {
        parent: 9420,
        assignee: "kai",
        after: [9422],
      }),
      cardOf(g, 9424, "Archive reproducible build logs per platform", "done", {
        parent: 9420,
        assignee: "stella",
        after: [9423],
      }),
      cardOf(g, 9431, "Stream Windows installer build progress without blocking", "doing", {
        assignee: "kai",
        after: [9403],
      }),
      cardOf(
        g,
        9432,
        "Coordinate cross-platform updater manifest generation with very long multi-word description",
        "doing",
        {
          assignee: "mira",
          after: [9403, 9413],
        },
      ),
      cardOf(g, 9433, "Resolve Apple Silicon notarization timeout on congested runner", "doing", {
        assignee: "rex",
        after: [9413, 9424],
        flags: ["blocked"],
        open: {
          kind: "problem",
          by: "rex",
          message: 2,
          at: g.last_at,
          text: "Notary service queue exceeded 15 minutes during peak window",
        },
      }),
      cardOf(g, 9434, "Verify localized zh-CN and EN installer banners at 367px width", "doing", {
        assignee: "iris",
        after: [9424],
      }),
      cardOf(g, 9435, "Smoke-test Windows upgrade from previous release", "todo", {
        assignee: "kai",
        after: [9431, 9432],
        waiting_on: [9431, 9432],
      }),
      cardOf(g, 9436, "Verify SHA-256 and detached signatures for both platforms", "todo", {
        assignee: "mira",
        after: [9432, 9433],
        waiting_on: [9432, 9433],
      }),
      cardOf(g, 9437, "Run macOS clean-install check on notarized bundle", "todo", {
        assignee: "rex",
        after: [9433, 9434],
        waiting_on: [9433, 9434],
      }),
      cardOf(g, 9438, "Check narrow-window update banner contrast in light and dark", "todo", {
        assignee: "otto",
        after: [9434],
        waiting_on: [9434],
      }),
      cardOf(g, 9439, "Stage private draft release and inspect release notes", "todo", {
        assignee: "vic",
        after: [9435, 9436],
        waiting_on: [9435, 9436],
      }),
      cardOf(g, 9440, "Verify ranged HTTP downloads on both updater payloads", "todo", {
        assignee: "tess",
        after: [9436, 9437, 9438],
        waiting_on: [9436, 9437, 9438],
      }),
      cardOf(g, 9441, "Confirm tagged source matches deterministic fingerprint", "todo", {
        assignee: "stella",
        after: [9439, 9440, 9403],
        waiting_on: [9439, 9440],
      }),
      cardOf(g, 9442, "Publish verified update feed for Windows and Apple Silicon", "todo", {
        assignee: "lead",
        after: [9441],
        waiting_on: [9441],
      }),
    ];
  }
  if (g.id === THREAD_IDS.idle) {
    return [
      cardOf(g, 9601, "复现断点续传中断后的临时文件残留", "done", { assignee: "stella" }),
      cardOf(g, 9602, "校验已下载分片的 SHA-256 完整性", "done", { assignee: "kai", after: [9601] }),
      cardOf(g, 9603, "断网恢复后自动清理损坏包并重新下载", "done", { assignee: "kai", after: [9602] }),
      cardOf(g, 9604, "在弱网环境下确认重新打开不报错", "done", { assignee: "tess", after: [9603] }),
    ];
  }
  return cards
    .filter((c) => !c.children?.length)
    .slice(0, 4)
    .map((c, i) => ({
      ...c,
      group_id: g.id,
      parent: null,
      status: ["done", "doing", "doing", "todo"][i],
      flags: [],
      open: i === 2 ? { kind: "finished", by: "kai", message: 1, at: g.last_at } : null,
    }));
};

/** Gives the group threads: they are in the list, and each opens on a short conversation of its own. */
async function installThreads(page, groupId, tasks) {
  let threads = [];
  await page.route(
    (url) => url.pathname === "/api/groups",
    async (route) => {
      const res = await route.fetch();
      const list = await res.json();
      const main = list.find((g) => g.id === groupId);
      threads = threadsOf(main);
      if (tasks) {
        main.thread_tasks = true;
        for (const g of threads) g.work = workOf(g);
      }
      Object.assign(main, { at_work: [WORKING], waited_for: [], last_at: ago(30) });
      main.last_line = { who: WORKING, text: ASIDES.at(-1)[1] };
      await route.fulfill({ response: res, json: [...list, ...threads] });
    },
  );
  // who is where: main's team at rest, and in each open thread the same people, at work where its row says so
  await page.route(
    (url) => url.pathname === `/api/groups/${groupId}/office`,
    async (route) => {
      const url = new URL(route.request().url());
      const { members } = await (await route.fetch({ url: `${url.origin}/api/groups/${groupId}` })).json();
      const team = members.map((m) => ({ ...m, status: "idle", waiting: null, action: null }));
      const action = { kind: "run", target: "pnpm check" };
      const threadAction = (group, name) =>
        group.id === THREAD_IDS.busy && name === "mira"
          ? { kind: "edit", target: "apps/gui/src/features/panel/panel.css" }
          : action;
      const inThread = (group) => (m) => ({
        ...m,
        group_id: group.id,
        ...(group.at_work.includes(m.name) && { status: "working", action: threadAction(group, m.name) }),
      });
      const open = threads.filter((g) => !g.closed_at);
      await route.fulfill({ json: [...team, ...open.flatMap((g) => team.map(inThread(g)))] });
    },
  );
  await page.route(
    (url) => /^\/api\/groups\/1\d\d\b/.test(url.pathname),
    async (route) => {
      const url = new URL(route.request().url());
      const [, , , id, ...rest] = url.pathname.split("/");
      const group = threads.find((g) => g.id === Number(id));
      const real = async (path) => (await route.fetch({ url: `${url.origin}/api/groups/${groupId}${path}` })).json();
      if (!group) return route.fallback();
      const said = (n, sender, text, over) => ({
        id: 100_000 + group.id * 10 + n,
        group_id: group.id,
        sender,
        text,
        mentions: [],
        kind: "chat",
        reply_to: null,
        attachments: [],
        meta: null,
        created_at: group.last_at,
        ...over,
      });
      const asks = [];
      if (group.waiting) {
        const options = ["先提交再合", "放到一边，合完放回来"].map((label, i) => ({ id: "AB"[i], label }));
        const ask = { prompt: group.last_line.text, options, recommended: "A" };
        asks.push(said(2, "lead", group.last_line.text, { kind: "ask", mentions: ["boss"], ask }));
      } else if (group.id === THREAD_IDS.busy) {
        const prompt = "16px 字号下窄面板允许任务标题折成三行吗？";
        const options = ["允许最多两行省略", "允许三行完整显示"].map((label, i) => ({ id: "AB"[i], label }));
        asks.push(
          said(2, "iris", prompt, { kind: "ask", mentions: ["boss"], ask: { prompt, options, recommended: "A" } }),
        );
      }
      if (rest[0] === "closed") {
        const params = { asks: [{ id: 1, text: group.last_line.text }], cards: [{ id: 912, title: group.title }] };
        return route.fulfill({
          status: 409,
          json: { error: "not finished", code: "thread_unfinished", params: { ...params, at_work: ["iris", "mira"] } },
        });
      }
      if (rest.length) {
        url.pathname = ["/api/groups", groupId, ...rest].join("/");
        if (rest[0] === "asks") return route.fulfill({ json: asks });
        if (rest[0] === "messages") return route.fulfill({ json: [] });
        if (rest[0] === "cards") {
          const list = group.work ? stepsOf(group, await real("/cards")) : [];
          if (rest[1]) return route.fulfill({ json: list.find((c) => c.id === Number(rest[1])) ?? list[0] });
          return route.fulfill({ json: list });
        }
        return route.fulfill({ response: await route.fetch({ url: url.href }) });
      }
      const { members, cards } = await real("");
      const messages = [said(0, "boss", `${group.title}？`), said(1, "lead", group.last_line.text)];
      // where a thread is the task, one of the boss's sentences was moved from here to another
      if (group.work && group.id === THREAD_IDS.still)
        messages.push(
          said(3, "boss", "顺便看看合并时谁在改同一个文件", {
            meta: { moved_to: { thread: THREAD_IDS.busy, message: 1 } },
          }),
        );
      await route.fulfill({
        json: {
          group,
          cards: group.work ? stepsOf(group, cards) : [],
          members: members.map((m) => ({
            ...m,
            group_id: group.id,
            waiting: null,
            status: group.at_work.includes(m.name) ? "working" : "idle",
            action: group.at_work.includes(m.name)
              ? group.id === THREAD_IDS.busy && m.name === "mira"
                ? { kind: "edit", target: "apps/gui/src/features/panel/panel.css" }
                : { kind: "run", target: "pnpm check" }
              : null,
          })),
          messages: [...messages, ...asks],
          asks,
        },
      });
    },
  );
}

const VIDEO_MIME = { webm: "video/webm", mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime" };

export async function install(page, { groupId, groupName }, { threads = false, tasks = false } = {}) {
  if (threads) await installThreads(page, groupId, tasks);
  // window.__layoutEvent(e): an event as if the daemon had sent it
  await page.addInitScript(() => {
    const Source = window.EventSource;
    let live = null;
    window.EventSource = class extends Source {
      constructor(...args) {
        super(...args);
        live = this;
      }
    };
    window.__layoutEvent = (e) => live.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(e) }));
  });
  let group = null;
  let working = null;
  let finished = null;
  // Ensure video previews play cleanly even when the throwaway daemon binary predates #870.
  await page.route(
    (url) =>
      (url.pathname === `/api/groups/${groupId}/attachments` || url.pathname === `/api/groups/${groupId}/file`) &&
      /\.(webm|mp4|m4v|mov)$/i.test(url.searchParams.get("path") ?? url.searchParams.get("name") ?? ""),
    async (route) => {
      const res = await route.fetch();
      const headers = { ...res.headers() };
      if (!headers["content-type"]?.startsWith("video/")) {
        const target = route.request().url();
        const ext = /\.(webm|mp4|m4v|mov)\b/i.exec(decodeURIComponent(target))?.[1].toLowerCase() ?? "webm";
        headers["content-type"] = VIDEO_MIME[ext] ?? "video/webm";
        delete headers["content-disposition"];
      }
      await route.fulfill({ response: res, headers });
    },
  );
  // the Members tab reads the whole project's people once more: the same one is at work there
  await page.route(
    (url) => !tasks && url.pathname === `/api/groups/${groupId}/office`,
    async (route) => {
      const res = await route.fetch();
      if (!res.ok()) return route.fulfill({ response: res });
      const list = await res.json();
      await route.fulfill({
        json: list.map((m) => (m.group_id === groupId && m.name === WORKING && working ? { ...m, ...working } : m)),
      });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/groups/${groupId}` && url.searchParams.has("conversation"),
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      // (the daemon's own answer says that the switch is off)
      if (tasks) body.group.thread_tasks = true;
      group = body.group;
      body.members = body.members.map((m) =>
        m.name === WORKING
          ? (working = { ...m, status: "working", waiting: null, action: { kind: "run", target: "pnpm check" } })
          : m,
      );
      // a member's message with an attachment ends a finished turn, so its run line and panel show
      const said = [...body.messages].reverse();
      const ended =
        said.find((m) => m.kind === "chat" && m.sender !== "boss" && m.attachments?.length) ??
        said.find((m) => m.kind === "chat" && m.sender !== "boss");
      if (ended) {
        ended.run_id = FINISHED;
        finished = ended.sender;
      }
      // members' words while they work, and a long message from one to another
      const last = body.messages.at(-1);
      body.messages.push(
        {
          id: last.id + 1,
          group_id: groupId,
          sender: "boss",
          text: [
            "我贴一张表看看气泡里有没有问题：",
            "",
            "| 选项 | 得到什么 | 失去 / 代价 |",
            "| --- | --- | --- |",
            "| **A：照常跑** | 本机的群和定时唤醒不中断，切回来就是最新的 | 两个后台同时在跑，占点资源，两边若绑了同一个微信可能重复推 |",
            "| **B：停掉** | 简单、省资源、不会重复推 | 连服务器期间本机的群全部暂停，定时唤醒错过 |",
          ].join("\n"),
          mentions: [],
          kind: "chat",
          reply_to: null,
          attachments: [],
          meta: null,
          created_at: new Date().toISOString(),
        },
        {
          id: last.id + 2,
          group_id: groupId,
          sender: "system",
          text: "rex 这一轮失败了",
          mentions: [],
          kind: "system",
          reply_to: null,
          attachments: [],
          meta: {
            code: "turn_failed",
            params: {
              member: "rex",
              error: "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)",
              run: 1,
              seconds: 725,
              card: null,
            },
          },
          created_at: new Date().toISOString(),
        },
        {
          id: last.id + 3,
          group_id: groupId,
          sender: "kai",
          text: "@mira " + "恢复时会新增一个版本，原来的记录都在，页面不用再确认一次。".repeat(24),
          mentions: ["mira"],
          kind: "chat",
          reply_to: null,
          attachments: [],
          meta: null,
          created_at: new Date().toISOString(),
        },
        ...ASIDES.map(([sender, text], i) => ({
          id: last.id + 4 + i,
          group_id: groupId,
          sender,
          text,
          mentions: [],
          kind: "aside",
          reply_to: null,
          attachments: [],
          meta: null,
          created_at: new Date().toISOString(),
        })),
      );
      await route.fulfill({ response: res, json: body });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/groups/${groupId}/runs` && url.searchParams.get("member") === WORKING,
    async (route) => {
      if (!group || !working) return route.fallback();
      await route.fulfill({ json: [runningRun(group, working)] });
    },
  );
  await page.route(
    (url) => url.pathname.endsWith(`/runs/${FINISHED}`),
    async (route) => {
      if (!group) return route.fallback();
      const member = { id: 0, name: finished ?? WORKING, engine: "claude" };
      const run = runningRun(group, member);
      await route.fulfill({
        json: {
          ...run,
          id: FINISHED,
          status: "ok",
          ended_at: new Date().toISOString(),
          steps: 1,
          recent: run.recent.slice(-1),
        },
      });
    },
  );
  const ahead = (s) => new Date(Date.now() + s * 1000).toISOString();
  let wakeups = [
    {
      id: 701,
      group_id: groupId,
      project_id: groupId,
      project_name: groupName,
      thread_title: null,
      member_id: 1,
      member: "mira",
      note: "每天早上汇总昨天的改动与未闭环任务",
      due_at: ahead(3 * 3600),
      cmd: null,
      cwd: null,
      every: 60,
      card: null,
      created_at: ago(7 * 86_400),
      checks: 0,
      last_at: null,
      last_code: null,
      last_out: null,
      repeat: { kind: "weekly", days: [1, 2, 3, 4, 5], at: "09:00" },
      runs: 6,
      last_fired_at: ago(21 * 3600),
      last_run_status: "ok",
      last_run_error: null,
      last_run_at: ago(21 * 3600 - 120),
      last_msg_id: 1,
      last_skipped_at: null,
    },
    {
      id: 702,
      group_id: groupId,
      project_id: groupId,
      project_name: groupName,
      thread_title: null,
      member_id: 2,
      member: "kai",
      note: "周五检查发版脚本和签名到期日",
      due_at: ahead(28 * 3600),
      cmd: null,
      cwd: null,
      every: 60,
      card: null,
      created_at: ago(14 * 86_400),
      checks: 0,
      last_at: null,
      last_code: null,
      last_out: null,
      repeat: { kind: "weekly", days: [5], at: "17:00" },
      runs: 2,
      last_fired_at: ago(5 * 86_400),
      last_run_status: "failed",
      last_run_error: "签名服务连接超时",
      last_run_at: ago(5 * 86_400 - 90),
      last_msg_id: 2,
      last_skipped_at: null,
    },
    {
      id: 703,
      group_id: groupId,
      project_id: groupId,
      project_name: groupName,
      thread_title: null,
      member_id: 2,
      member: "kai",
      note: "等待夜间构建完成并回报结果",
      due_at: null,
      cmd: ["bash", "-c", "test -f /tmp/nightly.done"],
      cwd: "/tmp",
      every: 120,
      card: null,
      created_at: ago(900),
      checks: 4,
      last_at: ago(30),
      last_code: 1,
      last_out: "RAW_LAYOUT_CHECK_OUT",
      repeat: null,
      runs: 0,
      last_fired_at: null,
      last_run_status: null,
      last_run_error: null,
      last_run_at: null,
      last_msg_id: null,
      last_skipped_at: null,
    },
  ];
  await page.route(
    (url) => url.pathname === "/api/wakeups",
    async (route) => {
      await route.fulfill({ json: wakeups });
    },
  );
  await page.route(
    (url) => /^\/api\/groups\/\d+\/wakeups\/\d+$/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      const id = Number(new URL(route.request().url()).pathname.split("/").pop());
      wakeups = wakeups.filter((w) => w.id !== id);
      await route.fulfill({ json: { ok: true } });
    },
  );
  return { working: WORKING, groupId };
}
