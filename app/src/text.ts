// Every word shown by the app, in Chinese and English. Kit parts hold no text of their own; pages
// read strings and formatters from here.
import { type Ms, type PostState, type Refusal, type WorkState } from "@quattro/contract";

import shown from "../src-tauri/name.json";
import type { TroubleText, UnusableText } from "./pages/trouble.ts";

/** The name the boss sees; the installer and the window read it there too. */
const NAME = shown.name;

export type Locale = "zh" | "en";

export interface Text {
  locale: Locale;
  appName: string;
  boss: string;
  moderator: string;
  rail: {
    projects: string;
    newResult: string;
    working: string;
    addProject: string;
    emptyProjects: string;
    members: string;
    settings: string;
    update: (version: string) => string;
  };
  menu: {
    file: string;
    edit: string;
    view: string;
    window: string;
    help: string;
    about: string;
    services: string;
    hide: string;
    hideOthers: string;
    quit: string;
    newPost: string;
    back: string;
    undo: string;
    redo: string;
    cut: string;
    copy: string;
    paste: string;
    selectAll: string;
    fullscreen: string;
    closeWindow: string;
  };
  window: {
    minimize: string;
    maximize: string;
    restore: string;
    close: string;
  };
  notice: {
    connecting: string;
    reconnecting: string;
    coreFailed: string;
    retry: string;
  };
  empty: {
    noProjects: string;
    addProject: string;
    folderPath: string;
    noPosts: string;
    postNotFound: string;
    backToHome: string;
  };
  home: {
    askPlaceholder: string;
    send: string;
    asking: string;
    doing: string;
    done: string;
    /** The group of solved posts with unseen updates. */
    news: string;
    /** On a row: how many comments are new. */
    fresh: (count: number) => string;
    activity: (people: readonly { name: string; title?: string }[]) => string;
    more: (count: number) => string;
    pending: string;
    searchPlaceholder: string;
    searching: string;
    noHits: string;
    searchMore: string;
    /** Above hits that do not have all the words. */
    searchNear: string;
    sectionFilter: string;
    allSections: string;
    noSectionPosts: string;
    /** On a solved row: still leaves a step for the boss. */
    todo: string;
    todoFilter: (count: number) => string;
    noTodoPosts: string;
    allPosts: string;
  };
  post: {
    back: string;
    reply: string;
    replyPlaceholder: string;
    endPlaceholder: string;
    send: string;
    retry: string;
    pending: string;
    members: string;
    working: string;
    queued: string;
    resting: string;
    halted: string;
    failed: string;
    failedWith: (reason: string) => string;
    solved: string;
    noComments: string;
    /** The moderator, while a question of its waits. */
    waits: string;
    moreReplies: (count: number) => string;
    progress: string;
    changes: string;
    state: Record<PostState, string>;
    joined: string;
    split: string;
    splitPlaceholder: string;
    originWhy: string;
    splitWhy: string;
    joinedWhy: string;
    joinedFromWhy: string;
    /** The newest thing in a post: that other one was joined into it. */
    joinedHere: (n: number, title: string) => string;
    /** Beside a result that a later post changed. */
    newer: (n: number) => string;
    /** The same before a link to that post. */
    newerWhy: string;
    related: string;
    best: string;
    picked: string;
    answerPlaceholder: string;
    answerSend: string;
    more: string;
    stop: string;
    resume: string;
    join: string;
    joinPlaceholder: string;
    attachLabel: string;
    removeLabel: string;
    uploading: string;
    uploadFailed: string;
    fileTooLarge: string;
    closeImage: string;
    meta: (n: number, time: string, section?: string | null) => string;
    todo: (text: string) => string;
    tickTodo: string;
  };
  /** What happened in a post while the boss was away. */
  away: {
    title: string;
    fold: string;
    unfold: string;
    asks: string;
    answered: string;
    stopped: string;
    solved: string;
    joined: string;
    did: (title: string) => string;
    toMerge: (title: string) => string;
    dropped: (title: string) => string;
    committed: string;
    moreFiles: (count: number) => string;
    more: (count: number) => string;
    said: (count: number) => string;
    names: (names: readonly string[]) => string;
  };
  usage: {
    title: string;
    total: (amount: string) => string;
    reread: (amount: string) => string;
    amount: (tokens: number) => string;
    share: (share: number) => string;
    parts: (read: string, wrote: string, reread: string) => string;
  };
  notify: {
    asking: string;
    halted: string;
    done: string;
  };
  work: {
    who: (owner: string, helpers: readonly string[], done: boolean) => string;
    stage: Record<WorkState, string>;
    waitingFor: (titles: readonly string[]) => string;
    files: (count: number) => string;
    beadsLabel: (stages: readonly WorkState[]) => string;
    replyPlaceholder: string;
    stopped: string;
    stoppedNote: string;
    dropped: string;
  };
  changes: {
    title: string;
    openPost: string;
    openWork: (title: string) => string;
    close: string;
    refresh: string;
    filesToggle: string;
    filterPlaceholder: string;
    noMatches: string;
    empty: string;
    loading: string;
    gone: string;
    loadFailed: string;
    binary: string;
    noDiff: string;
    lineEnding: string;
    cut: string;
    moreFiles: (left: number) => string;
    truncatedList: (shown: number, total: number) => string;
    moreLines: (left: number) => string;
    showAllLines: (count: number) => string;
    layout: string;
    unified: string;
    split: string;
    kind: Record<"added" | "changed" | "removed", string>;
    typeTag: { image: string; binary: string };
    image: {
      before: string;
      after: string;
      added: string;
      removed: string;
      missing: string;
      loading: string;
    };
  };
  members: {
    title: string;
    empty: string;
    add: string;
    save: string;
    cancel: string;
    change: (name: string) => string;
    name: string;
    namePlaceholder: string;
    nameRule: string;
    nameTaken: string;
    role: string;
    rolePlaceholder: string;
    roleNeeded: string;
    engine: string;
    engineMissing: (engine: string, missing: string) => string;
    listSeparator: string;
    model: string;
    defaultModel: (model?: string) => string;
    leave: string;
    leaveTitle: (name: string) => string;
    leaveNote: string;
  };
  settings: {
    title: string;
    app: string;
    theme: string;
    themes: Record<"system" | "light" | "dark", string>;
    notify: string;
    notifyNote: string;
    notifyBlocked: string;
    update: {
      label: string;
      check: string;
      checking: string;
      latest: string;
      noneYet: string;
      install: string;
      installNote: (version: string) => string;
      downloading: (percent: number | null) => string;
      restarting: string;
      checkFailed: string;
      installFailed: string;
      retry: string;
    };
    engines: string;
    ready: string;
    unusable: UnusableText;
    core: string;
    version: string;
    running: string;
    formatFor: (ms: number) => string;
    home: string;
    working: string;
    people: (n: number) => string;
    stop: string;
    stopNote: string;
    stopTitle: string;
    stopWorking: (n: number) => string;
    stopIdle: string;
    cancel: string;
    stopping: string;
    stopped: string;
    stoppedNote: string;
    start: string;
  };
  wechat: {
    title: string;
    /** Reserved one-line note above the connect button (whether scanning here disconnects old Quattro; wording from opus/lead). */
    oldQuattroNote: string;
    connectLabel: string;
    connectNote: string;
    connect: string;
    starting: string;
    startingNote: string;
    scan: string;
    scanNote: string;
    qrAlt: string;
    confirm: string;
    confirmNote: string;
    code: string;
    codeNote: string;
    codeInput: string;
    codePlaceholder: string;
    submitCode: string;
    cancel: string;
    enabled: string;
    usage: string;
    waits: (count: number) => string;
    disconnect: string;
    disconnectNote: string;
    disconnectTitle: string;
    disconnectConfirm: string;
    expired: string;
    expiredNote: string;
    reconnect: string;
  };
  /** A project whose folder cannot be found (`Project.missing`). */
  folder: {
    missing: string;
    missingAt: (path: string) => string;
    choose: string;
    /** Why the core refused the chosen folder, from its English `message`; what is not known stays as it is. */
    refused: (message: string) => string;
  };
  /** Removing a project from Quattro without touching its folder. */
  removeProject: {
    action: string;
    title: (name: string) => string;
    note: string;
    working: (n: number) => string;
    workingUnknown: string;
    confirm: string;
    stopAndConfirm: string;
    cancel: string;
  };
  /** A post that nobody goes on with. */
  stop: {
    stopped: string;
    quota: string;
    missing: string;
    because: (why: string) => string;
    later: string;
    /** What happened, then what to do about it. */
    line: (what: string, todo: string) => string;
    /** Opens and closes the engine's own words. */
    own: string;
    ownClose: string;
    trouble: TroubleText;
  };
  /** A post in progress waiting to try again by itself (`retry_at`). */
  retry: {
    away: (when: string) => string;
    quota: (when: string) => string;
    now: string;
    formatWhen: (ms: Ms, now?: Ms) => string;
  };
  /** A post that goes on by itself once another is done (`waits_for`). */
  waits: { line: (n: number) => string; open: (n: number) => string };
  refusal: Record<Refusal | "gone", string>;
  /** It was not refused: it did not come to the core. */
  unreachable: string;
  /** Localizes default English section names (`Feature`, `Issue`, `Design`, `Discussion`, `Question`). */
  sectionName: (section: string) => string;
  /** Compact clock/date for lists: today `16:02`, yesterday `昨天`, earlier `12月20日`. */
  formatTime: (ms: Ms, now?: Ms) => string;
  /** Full clock/date for post header and comments: today `16:02`, earlier dates include the clock (`12月20日 16:02`). */
  formatDateTime: (ms: Ms, now?: Ms) => string;
}

/** Default sections from the core are fixed English; Chinese UI maps them, unknown names pass through. */
export const SECTION_LABELS_ZH: Readonly<Record<string, string>> = {
  Feature: "功能",
  Issue: "问题",
  Design: "设计",
  Discussion: "讨论",
  Question: "提问",
};

export function sectionNameFor(locale: Locale, section: string): string {
  if (locale !== "zh") return section;
  return Object.hasOwn(SECTION_LABELS_ZH, section) ? SECTION_LABELS_ZH[section] : section;
}

function detectLocale(): Locale {
  if (typeof navigator === "undefined") return "zh";
  const lang = (navigator.language || "zh").toLowerCase();
  return lang.startsWith("zh") ? "zh" : "en";
}

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatTimeFor(locale: Locale, ms: Ms, now = Date.now(), withClockOnOlder = false): string {
  const d = new Date(ms);
  const t = new Date(now);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const clock = `${hh}:${mm}`;

  const sameDay = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
  if (sameDay) return clock;

  const y = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1);
  const isYesterday =
    d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate();
  if (isYesterday) {
    const label = locale === "zh" ? "昨天" : "Yesterday";
    return withClockOnOlder ? `${label} ${clock}` : label;
  }

  const m = d.getMonth() + 1;
  const day = d.getDate();
  const sameYear = d.getFullYear() === t.getFullYear();
  const date =
    locale === "zh"
      ? sameYear
        ? `${m}月${day}日`
        : `${d.getFullYear()}年${m}月${day}日`
      : sameYear
        ? `${MONTHS_EN[m - 1]} ${day}`
        : `${MONTHS_EN[m - 1]} ${day}, ${d.getFullYear()}`;
  return withClockOnOlder ? `${date} ${clock}` : date;
}

function formatRetryWhenFor(locale: Locale, ms: Ms, now = Date.now()): string {
  const d = new Date(ms);
  const t = new Date(now);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const clock = `${hh}:${mm}`;

  const sameDay = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
  if (sameDay) return locale === "zh" ? clock : `at ${clock}`;

  const tom = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tom.getFullYear() && d.getMonth() === tom.getMonth() && d.getDate() === tom.getDate();
  if (isTomorrow) return locale === "zh" ? `明天 ${clock}` : `tomorrow at ${clock}`;

  const m = d.getMonth() + 1;
  const day = d.getDate();
  const sameYear = d.getFullYear() === t.getFullYear();
  if (locale === "zh") {
    return sameYear ? `${m}月${day}日 ${clock}` : `${d.getFullYear()}年${m}月${day}日 ${clock}`;
  }
  const date = sameYear ? `${m}/${day}` : `${d.getFullYear()}/${m}/${day}`;
  return `on ${date} at ${clock}`;
}

/** How long something has been going on, in its two largest units. */
function formatSpanFor(locale: Locale, ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const [d, h, m] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  if (locale === "zh") {
    if (d) return h ? `${d} 天 ${h} 小时` : `${d} 天`;
    if (h) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
    return m ? `${m} 分钟` : "不到 1 分钟";
  }
  if (d) return h ? `${d} d ${h} h` : `${d} d`;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  return m ? `${m} min` : "less than a minute";
}

function formatBeadsLabel(locale: Locale, stages: readonly WorkState[], labels: Record<WorkState, string>): string {
  if (stages.length === 0) return locale === "zh" ? "暂无进度" : "No work yet";
  const counts: Record<WorkState, number> = { waiting: 0, asking: 0, doing: 0, review: 0, done: 0 };
  for (const s of stages) counts[s] += 1;
  if (counts.done === stages.length) {
    return locale === "zh" ? `${stages.length} 件事，全部已完成` : `${stages.length} of ${stages.length} done`;
  }
  const order: readonly WorkState[] = ["asking", "done", "review", "doing", "waiting"];
  const parts: string[] = [];
  for (const s of order) {
    if (counts[s] > 0) {
      parts.push(locale === "zh" ? `${counts[s]} ${labels[s]}` : `${counts[s]} ${labels[s].toLowerCase()}`);
    }
  }
  return locale === "zh"
    ? `${stages.length} 件事：${parts.join("，")}`
    : `${stages.length} ${stages.length === 1 ? "piece" : "pieces"}: ${parts.join(", ")}`;
}

/** A count as people say it: 3200, 12.3 万, 1.2 亿; 3.2K, 1.2M. */
function formatAmount(locale: Locale, count: number): string {
  const steps: ReadonlyArray<readonly [number, string]> =
    locale === "zh"
      ? [
          [1e8, " 亿"],
          [1e4, " 万"],
        ]
      : [
          [1e9, "B"],
          [1e6, "M"],
          [1e3, "K"],
        ];
  for (const [step, unit] of steps) {
    // (what rounds up to the step is said in it)
    if (count >= step * 0.9995) {
      const n = count / step;
      return `${n >= 99.95 ? Math.round(n) : Math.round(n * 10) / 10}${unit}`;
    }
  }
  return String(count);
}

function formatShare(share: number): string {
  const percent = Math.round(share * 100);
  return percent === 0 && share > 0 ? "<1%" : `${percent}%`;
}

const WORK_STAGE_ZH: Record<WorkState, string> = {
  waiting: "等待",
  asking: "等你",
  doing: "正在做",
  review: "待合并",
  done: "做完",
};

const WORK_STAGE_EN: Record<WorkState, string> = {
  waiting: "Waiting",
  asking: "Waiting for you",
  doing: "In progress",
  review: "Ready to merge",
  done: "Done",
};

const POST_STATE_ZH: Record<PostState, string> = {
  asking: "等你",
  halted: "已停下",
  doing: "进行中",
  done: "已解决",
};

const POST_STATE_EN: Record<PostState, string> = {
  asking: "Waiting for you",
  halted: "Stopped",
  doing: "In progress",
  done: "Solved",
};

/** At the start of a Chinese sentence. */
const engineZh = (engine: string | null) => (engine ? `${engine} ` : "引擎");

const FOLDER_REFUSED_ZH: [begins: string, zh: string][] = [
  ["there is no folder", "找不到这个文件夹"],
  ["the project was moved while choosing a folder", "项目刚刚换过文件夹，请再看一眼"],
  ["another project already uses this folder", "另一个项目已经在用这个文件夹"],
  ["the original project folder is still present", "原来的文件夹还在"],
  ["choose the original project folder", "这不是原来的项目，请选它挪过去的位置"],
  ["cannot reconnect the project's work", "做到一半的改动接不上这个文件夹，请选原来那个项目挪过去的位置"],
];

const ZH: Text = {
  locale: "zh",
  appName: NAME,
  boss: "你",
  moderator: "版主",
  rail: {
    projects: "本机",
    newResult: "有新结果",
    working: "在做",
    addProject: "添加项目文件夹",
    emptyProjects: "还没有项目",
    members: "成员",
    settings: "设置",
    update: (version) => `有新版本 ${version}`,
  },
  menu: {
    file: "文件",
    edit: "编辑",
    view: "显示",
    window: "窗口",
    help: "帮助",
    about: `关于 ${NAME}`,
    services: "服务",
    hide: `隐藏 ${NAME}`,
    hideOthers: "隐藏其他应用",
    quit: `退出 ${NAME}`,
    newPost: "发帖",
    back: "返回",
    undo: "撤销",
    redo: "重做",
    cut: "剪切",
    copy: "复制",
    paste: "粘贴",
    selectAll: "全选",
    fullscreen: "切换全屏",
    closeWindow: "关闭窗口",
  },
  window: {
    minimize: "最小化",
    maximize: "最大化",
    restore: "还原",
    close: "关闭窗口",
  },
  notice: {
    connecting: "正在连接后台…",
    reconnecting: "正在重新连接…",
    coreFailed: "无法启动后台服务",
    retry: "重试",
  },
  empty: {
    noProjects: "选择一个项目文件夹即可开始。",
    addProject: "选择项目文件夹",
    folderPath: "项目文件夹路径",
    noPosts: "还没有帖子，在上方写一句话开始吧。",
    postNotFound: "找不到这个帖子。",
    backToHome: "返回首页",
  },
  home: {
    askPlaceholder: "说一句就能开帖，标题由版主补上",
    send: "发帖",
    asking: "等你",
    doing: "进行中",
    done: "已解决",
    news: "有新的",
    fresh: (count) => `${count} 条新的`,
    activity: (people) =>
      people.map(({ name, title }) => (title ? `${name} 在做${title}` : `${name} 在处理这篇帖子`)).join("，") ||
      "等待成员开始处理",
    more: (count) => `还有 ${count} 条`,
    pending: "发送中…",
    searchPlaceholder: "搜索，@名字 只看某人说的",
    searching: "搜索中…",
    noHits: "没有找到相关内容",
    searchMore: "只列了前 50 条",
    searchNear: "没有完全一样的，这几帖比较像",
    sectionFilter: "按分类筛选",
    allSections: "全部分类",
    noSectionPosts: "这一类里还没有帖子",
    todo: "还差你一步",
    todoFilter: (count) => (count > 0 ? `还差你一步 ${count}` : "还差你一步"),
    noTodoPosts: "没有还差你一步的帖子",
    allPosts: "查看全部",
  },
  post: {
    back: "帖子",
    reply: "回复",
    replyPlaceholder: "回复这件事",
    endPlaceholder: "补充想法，或者交代一件新的事",
    send: "发送",
    retry: "重试",
    pending: "发送中…",
    members: "在这个帖子里",
    working: "正在工作",
    queued: "排队中",
    resting: "空闲",
    halted: "停下了，你说句话就继续",
    failed: "执行失败",
    failedWith: (reason) => `失败：${reason}`,
    solved: "已解决",
    noComments: "版主正在看这个帖子",
    waits: "等你回答",
    moreReplies: (count) => `展开其余 ${count} 条回复`,
    progress: "进度",
    changes: "改动",
    state: POST_STATE_ZH,
    joined: "已并入",
    split: "另开一帖",
    splitPlaceholder: "补充一句说明（可留空）",
    originWhy: "来自",
    splitWhy: "分出",
    joinedWhy: "已并入",
    joinedFromWhy: "并入",
    joinedHere: (n, title) => `#${n} ${title} 并到了这一帖`,
    newer: (n) => `已有新答案，见 #${n}`,
    newerWhy: "已有新答案，见",
    related: "相关帖子",
    best: "推荐",
    picked: "已选",
    answerPlaceholder: "写下你的答案",
    answerSend: "提交答案",
    more: "更多操作",
    stop: "停止",
    resume: "继续",
    join: "并到另一帖",
    joinPlaceholder: "搜要并入的帖子",
    attachLabel: "添加附件",
    removeLabel: "移除附件",
    uploading: "上传中…",
    uploadFailed: "上传失败",
    fileTooLarge: "文件超过 100 MB",
    closeImage: "关闭大图",
    meta: (n, time, section) => (section ? `#${n} · ${sectionNameFor("zh", section)} · ${time}` : `#${n} · ${time}`),
    todo: (text) => `还差你一步：${text}`,
    tickTodo: "做完了",
  },
  away: {
    title: "你不在的时候",
    fold: "收起",
    unfold: "展开",
    asks: "等你回答",
    answered: "问的，你已回答",
    stopped: "停下了，等你",
    solved: "解决了这个帖子",
    joined: "把这个帖子并入了另一帖",
    did: (title) => `做完了「${title}」`,
    toMerge: (title) => `做完了「${title}」，等合并`,
    dropped: (title) => `「${title}」不做了`,
    committed: "直接改了文件",
    moreFiles: (count) => `还有 ${count} 个文件`,
    more: (count) => `还有 ${count} 件`,
    said: (count) => `${count} 条新回复`,
    names: (names) => names.join("、"),
  },
  usage: {
    title: "用量",
    total: (amount) => `一共 ${amount} token`,
    reread: (amount) => `反复读旧内容的 ${amount} 没算进去，那部分便宜得多`,
    amount: (tokens) => formatAmount("zh", tokens),
    share: formatShare,
    parts: (read, wrote, reread) => `新读 ${read} · 写出 ${wrote} · 另外反复读旧内容 ${reread}`,
  },
  notify: {
    asking: "等你回答",
    halted: "已停下",
    done: "已解决",
  },
  work: {
    who: (owner, helpers, done) => {
      const base = done ? `${owner} 做的` : `${owner} 来做`;
      return helpers.length ? `${base}，${helpers.join("、")} 帮看` : base;
    },
    stage: WORK_STAGE_ZH,
    waitingFor: (titles) => (titles.length ? `等 ${titles.join("、")}` : "等待前置完成"),
    files: (count) => `${count} 个文件`,
    beadsLabel: (stages) => formatBeadsLabel("zh", stages, WORK_STAGE_ZH),
    replyPlaceholder: "回复这件事",
    stopped: "已停下",
    stoppedNote: "这件事已停下，点继续或回复即可恢复",
    dropped: "不做了",
  },
  changes: {
    title: "改动",
    openPost: "查看全部改动",
    openWork: (title) => `查看「${title}」的改动`,
    close: "关闭",
    refresh: "刷新",
    filesToggle: "文件列表",
    filterPlaceholder: "筛选文件",
    noMatches: "没有匹配的文件",
    empty: "还没有改动",
    loading: "正在读取…",
    gone: "这些改动已经找不到了",
    loadFailed: "没读到改动：连不上后台，请再试一次。",
    binary: "二进制文件，无法按行查看",
    noDiff: "没有行改动",
    lineEnding: "只改了行尾的换行",
    cut: "改动太大，只显示开头部分",
    moreFiles: (left) => `再显示更多（还剩 ${left} 个）`,
    truncatedList: (shown, total) => `只列出前 ${shown} 个，共 ${total} 个文件`,
    moreLines: (left) => `再显示更多（还剩 ${left} 行）`,
    showAllLines: (count) => `显示全部 ${count} 行`,
    layout: "显示方式",
    unified: "统一",
    split: "并排",
    kind: { added: "新增", changed: "修改", removed: "删除" },
    typeTag: { image: "图片", binary: "二进制" },
    image: {
      before: "改前",
      after: "改后",
      added: "新增",
      removed: "已删除",
      missing: "无法显示图片",
      loading: "正在加载图片…",
    },
  },
  members: {
    title: "成员",
    empty: "还没有常驻成员。版主会自己找帮手，想让谁一直在，就加在这里。",
    add: "添加成员",
    save: "保存",
    cancel: "取消",
    change: (name) => `修改 ${name}`,
    name: "名字",
    namePlaceholder: "小写英文，如 mira",
    nameRule: "用小写英文字母、数字和 -，字母开头，不以 - 结尾，最多 24 个。",
    nameTaken: "这个名字已经有人用了。",
    role: "负责",
    rolePlaceholder: "如 桌面端、评审",
    roleNeeded: "写一句负责什么，版主按它派活。",
    engine: "引擎",
    engineMissing: (engine, missing) => `${engine}：${missing}`,
    listSeparator: "；",
    model: "模型",
    defaultModel: (model) => (model ? `默认（${model}）` : "默认"),
    leave: "移出项目",
    leaveTitle: (name) => `把 ${name} 移出项目？`,
    leaveNote: "手上的活会停下，说过的话都留着，以后不能再叫。",
  },
  settings: {
    title: "设置",
    app: "这台电脑",
    theme: "外观",
    themes: { system: "跟随系统", light: "浅色", dark: "深色" },
    notify: "通知",
    notifyNote: "帖子等你、停下或做完时提醒",
    notifyBlocked: `Mac 没有允许 ${NAME} 发通知。请到“系统设置”的“通知”里允许`,
    update: {
      label: "更新",
      check: "检查更新",
      checking: "正在检查…",
      latest: "已经是最新",
      noneYet: "还没有新版本",
      install: "更新并重启",
      installNote: (version) => `有新版本 ${version}。窗口会关一下再打开，成员手上的活不会丢。`,
      downloading: (percent) => (percent === null ? "正在下载…" : `正在下载 ${percent}%`),
      restarting: "正在重启…",
      checkFailed: "没能检查更新，请看看网络",
      installFailed: "没能更新，现在的版本照常能用",
      retry: "重试",
    },
    engines: "引擎",
    ready: "可用",
    unusable: {
      notInstalled: { what: "电脑上没找到", todo: "要用它就先装好；不用就不管" },
      signIn: { what: "没登录，或者登录过期了", todo: "要用它就在这台电脑上重新登录；不用就不管" },
      network: { what: "连不上它的服务", todo: "看看网络和代理；都没问题就过一会儿再来看" },
      unknown: { what: "没问到结果，现在用不了", todo: "过一会儿再来看；还这样，就看看原话" },
    },
    core: "后台",
    version: "版本",
    running: "已运行",
    formatFor: (ms) => formatSpanFor("zh", ms),
    home: "数据文件夹",
    working: "正在干活",
    people: (n) => (n ? `${n} 人` : "没有人"),
    stop: "停掉后台",
    stopNote: "所有成员都会停下；重新启动后接着做",
    stopTitle: "停掉后台？",
    stopWorking: (n) => `${n} 人正在干活，会停在手上这一步，重新启动后自动接着做。停着的时候没有通知。`,
    stopIdle: "现在没有人干活。停着的时候帖子不会有进展，也没有通知。",
    cancel: "取消",
    stopping: "正在停…",
    stopped: "后台已停",
    stoppedNote: "点启动或重新打开 Quattro，就接着做",
    start: "启动",
  },
  wechat: {
    title: "微信",
    oldQuattroNote: "原来的 Quattro 如果也连着微信，扫码后可能会掉线；掉了的话，到那边重新扫一次。",
    connectLabel: "连接微信",
    connectNote: "在微信里接收待你处理的帖子并直接回复，离开电脑也不耽误",
    connect: "连接",
    starting: "正在准备二维码…",
    startingNote: "请稍候，马上可以扫码",
    scan: "用微信扫码连接",
    scanNote: "打开手机微信扫一扫；二维码过期会自动刷新",
    qrAlt: "连接微信的二维码",
    confirm: "已扫码，请在手机上确认",
    confirmNote: "在微信里点确认登录即可继续",
    code: "输入手机上显示的数字",
    codeNote: "微信需要确认这组验证码",
    codeInput: "验证码",
    codePlaceholder: "输入数字",
    submitCode: "确认",
    cancel: "取消",
    enabled: "推送与回复",
    usage: "在微信里发 ? 看清单，#12 内容 回帖，+ 内容 开新帖",
    waits: (count) =>
      `有 ${count} 条消息正等着发到微信：先在微信里给它发任意一句话（发一个 . 就行），发过之后才会开始推送`,
    disconnect: "断开连接",
    disconnectNote: "移除当前微信账号，之后需要重新扫码连接",
    disconnectTitle: "断开微信连接？",
    disconnectConfirm: "断开后不再往微信推送，也不会收到微信回复，以后需要重新扫码连接。",
    expired: "微信登录已过期",
    expiredNote: "需要重新扫码连接，恢复微信推送与回复",
    reconnect: "重新连接",
  },
  folder: {
    missing: "文件夹不见了",
    missingAt: (path) => `文件夹不见了：${path}`,
    choose: "重新选文件夹",
    refused: (message) => FOLDER_REFUSED_ZH.find(([begins]) => message.startsWith(begins))?.[1] ?? message,
  },
  removeProject: {
    action: "移除",
    title: (name) => `移除「${name}」？`,
    note: "只是从 Quattro 里拿掉，文件夹里的东西一个都不动。以后再加同一个文件夹，旧帖会一起回来。",
    working: (n) => `${n} 人正在干活，继续就会停下他们。`,
    workingUnknown: "有人正在干活，继续就会停下他们。",
    confirm: "移除",
    stopAndConfirm: "停下并移除",
    cancel: "取消",
  },
  stop: {
    stopped: "停下了，你说句话就继续",
    quota: "额度已用完",
    missing: "文件夹不见了",
    because: (why) => `已停下 · ${why}`,
    later: "额度恢复后可以继续",
    line: (what, todo) => `${what}。${todo}`,
    own: "看原话",
    ownClose: "收起原话",
    trouble: {
      disk: { what: () => "电脑磁盘满了", todo: "清出一些空间，再点「继续」" },
      folder: {
        what: () => "成员的工作文件夹没准备好",
        todo: "先点「继续」再试；还停，就回一句让版主查",
      },
      tooLong: {
        what: () => "对话或附件太大，引擎装不下了",
        todo: "再点「继续」多半还会停，最好另发一帖，写上要紧的",
      },
      refused: { what: (engine) => `${engineZh(engine)}不肯接着做这件事`, todo: "换个说法回复一句" },
      trust: {
        what: (engine) => `${engineZh(engine)}还不信任这个文件夹`,
        todo: "先点「继续」再试；还停，就到原话里的文件夹打开它一次，选信任",
      },
      notInstalled: {
        what: (engine) => `电脑上没找到${engine ? ` ${engine}` : "要用的引擎"}`,
        todo: "装好后再点「继续」",
      },
      pay: {
        what: (engine) => `${engineZh(engine)}账号的余额或套餐不够用`,
        todo: "充值或换套餐后，再点「继续」",
      },
      model: {
        what: () => "成员用的模型现在用不了",
        todo: "先点「继续」再试；还停，常驻成员可以在「成员」页换个模型",
      },
      service: {
        what: (engine) => `${engineZh(engine)}的服务出了问题，不是你这边的事`,
        todo: "过一会儿再点「继续」",
      },
      signIn: {
        what: (engine) => `${engineZh(engine)}没登录，或者登录过期了`,
        todo: "在这台电脑上重新登录，再点「继续」",
      },
      network: { what: () => "网络断了，连不上引擎的服务", todo: "看看网络和代理，通了再点「继续」" },
      cut: { what: () => "成员没跑起来，或者中途断了", todo: "点「继续」就接着做" },
      unknown: { what: () => "引擎出了错，没认出是哪一种", todo: "先点「继续」再试；还停，就看看原话" },
    },
  },
  retry: {
    away: (when) => `连不上服务，${when} 再试`,
    quota: (when) => `额度已用完，${when} 再试`,
    now: "现在就试",
    formatWhen: (ms, now) => formatRetryWhenFor("zh", ms, now),
  },
  waits: { line: (n) => `等 #${n} 做完`, open: (n) => `打开 #${n}` },
  refusal: {
    invalid: "内容无效，请检查后重试。",
    unknown: "连接凭证无效，请重新连接。",
    not_allowed: "当前没有执行此操作的权限。",
    not_found: "目标对象不存在或已被移除。",
    conflict: "现在还不能这样做。",
    gone: "这些改动已经找不到了。",
  },
  unreachable: "没发出去：连不上后台，请再试一次。",
  sectionName: (section) => sectionNameFor("zh", section),
  formatTime: (ms, now) => formatTimeFor("zh", ms, now, false),
  formatDateTime: (ms, now) => formatTimeFor("zh", ms, now, true),
};

const EN: Text = {
  locale: "en",
  appName: NAME,
  boss: "You",
  moderator: "Moderator",
  rail: {
    projects: "This computer",
    newResult: "New result",
    working: "Working",
    addProject: "Add project folder",
    emptyProjects: "No projects yet",
    members: "Members",
    settings: "Settings",
    update: (version) => `New: ${version}`,
  },
  menu: {
    file: "File",
    edit: "Edit",
    view: "View",
    window: "Window",
    help: "Help",
    about: `About ${NAME}`,
    services: "Services",
    hide: `Hide ${NAME}`,
    hideOthers: "Hide Others",
    quit: `Quit ${NAME}`,
    newPost: "New Post",
    back: "Back",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select All",
    fullscreen: "Toggle Full Screen",
    closeWindow: "Close Window",
  },
  window: {
    minimize: "Minimize",
    maximize: "Maximize",
    restore: "Restore",
    close: "Close window",
  },
  notice: {
    connecting: "Connecting to the background service…",
    reconnecting: "Reconnecting…",
    coreFailed: "Could not start the background service",
    retry: "Retry",
  },
  empty: {
    noProjects: "Choose a project folder to get started.",
    addProject: "Choose project folder",
    folderPath: "Project folder path",
    noPosts: "No posts yet. Write something above to get started.",
    postNotFound: "This post could not be found.",
    backToHome: "Back to home",
  },
  home: {
    askPlaceholder: "Write something to start a post — the moderator will add a title",
    send: "Post",
    asking: "Waiting for you",
    doing: "In progress",
    done: "Solved",
    news: "New",
    fresh: (count) => `${count} new`,
    activity: (people) =>
      people.map(({ name, title }) => `${name} is working on ${title || "this post"}`).join(", ") ||
      "Waiting for work to start",
    more: (count) => `${count} more`,
    pending: "Sending…",
    searchPlaceholder: "Search words or @name",
    searching: "Searching…",
    noHits: "Nothing found",
    searchMore: "Showing the first 50 results",
    searchNear: "No exact match. These posts are similar",
    sectionFilter: "Filter by section",
    allSections: "All sections",
    noSectionPosts: "No posts in this section",
    todo: "Left for you",
    todoFilter: (count) => (count > 0 ? `Left for you ${count}` : "Left for you"),
    noTodoPosts: "No posts left for you",
    allPosts: "Show all",
  },
  post: {
    back: "Posts",
    reply: "Reply",
    replyPlaceholder: "Reply here",
    endPlaceholder: "Add a thought, or ask for something new",
    send: "Send",
    retry: "Retry",
    pending: "Sending…",
    members: "In this post",
    working: "Working",
    queued: "Queued",
    resting: "Idle",
    halted: "Stopped — send a message to continue.",
    failed: "Failed",
    failedWith: (reason) => `Failed: ${reason}`,
    solved: "Solved",
    noComments: "The moderator is reading this post.",
    waits: "Waiting for your answer",
    moreReplies: (count) => `Show ${count} more ${count === 1 ? "reply" : "replies"}`,
    progress: "Progress",
    changes: "Changes",
    state: POST_STATE_EN,
    joined: "Joined",
    split: "Split into new post",
    splitPlaceholder: "Add a note (optional)",
    originWhy: "From",
    splitWhy: "Split off",
    joinedWhy: "Joined into",
    joinedFromWhy: "Joined from",
    joinedHere: (n, title) => `#${n} ${title} was joined into this post`,
    newer: (n) => `Newer answer in #${n}`,
    newerWhy: "Newer answer in",
    related: "Related posts",
    best: "Recommended",
    picked: "Chosen",
    answerPlaceholder: "Write your answer",
    answerSend: "Submit answer",
    more: "More actions",
    stop: "Stop",
    resume: "Resume",
    join: "Join into another post",
    joinPlaceholder: "Search a post to join into",
    attachLabel: "Attach files",
    removeLabel: "Remove",
    uploading: "Uploading…",
    uploadFailed: "Upload failed",
    fileTooLarge: "File is larger than 100 MB",
    closeImage: "Close image",
    meta: (n, time, section) => (section ? `#${n} · ${sectionNameFor("en", section)} · ${time}` : `#${n} · ${time}`),
    todo: (text) => `Left for you: ${text}`,
    tickTodo: "Mark done",
  },
  away: {
    title: "While you were away",
    fold: "Fold",
    unfold: "Show",
    asks: "waits for your answer",
    answered: "asked, and you answered",
    stopped: "Stopped, waits for you",
    solved: "solved this post",
    joined: "joined this post into another",
    did: (title) => `finished “${title}”`,
    toMerge: (title) => `finished “${title}”, to be merged`,
    dropped: (title) => `“${title}” was dropped`,
    committed: "changed files directly",
    moreFiles: (count) => (count === 1 ? "1 more file" : `${count} more files`),
    more: (count) => `${count} more`,
    said: (count) => (count === 1 ? "1 new reply" : `${count} new replies`),
    names: (names) => names.join(", "),
  },
  usage: {
    title: "Usage",
    total: (amount) => `${amount} tokens in all`,
    reread: (amount) => `Without ${amount} of earlier text read again, which costs far less`,
    amount: (tokens) => formatAmount("en", tokens),
    share: formatShare,
    parts: (read, wrote, reread) => `${read} read · ${wrote} written · besides, ${reread} read again`,
  },
  notify: {
    asking: "Waiting for your answer",
    halted: "Stopped",
    done: "Solved",
  },
  work: {
    who: (owner, helpers, done) => {
      const base = done ? `Done by ${owner}` : owner;
      return helpers.length ? `${base} · ${helpers.join(", ")} ${done ? "helped" : "helping"}` : base;
    },
    stage: WORK_STAGE_EN,
    waitingFor: (titles) => (titles.length ? `Waiting on ${titles.join(", ")}` : "Waiting on earlier work"),
    files: (count) => (count === 1 ? "1 file" : `${count} files`),
    beadsLabel: (stages) => formatBeadsLabel("en", stages, WORK_STAGE_EN),
    replyPlaceholder: "Reply to this piece",
    stopped: "Stopped",
    stoppedNote: "This piece is stopped. Resume or reply to continue",
    dropped: "Dropped",
  },
  changes: {
    title: "Changes",
    openPost: "View all changes",
    openWork: (title) => `View changes in “${title}”`,
    close: "Close",
    refresh: "Refresh",
    filesToggle: "Files",
    filterPlaceholder: "Filter files",
    noMatches: "No matching files",
    empty: "No changes yet",
    loading: "Loading…",
    gone: "These changes are no longer available",
    loadFailed: "Could not load changes: the background service cannot be reached. Try again.",
    binary: "Binary file — line changes cannot be shown",
    noDiff: "No changed lines",
    lineEnding: "Only the line ending changed",
    cut: "This diff is too large; only the beginning is shown",
    moreFiles: (left) => `Show more (${left} left)`,
    truncatedList: (shown, total) => `Showing the first ${shown} of ${total} files`,
    moreLines: (left) => `Show more (${left} lines left)`,
    showAllLines: (count) => `Show all ${count} lines`,
    layout: "Layout",
    unified: "Unified",
    split: "Split",
    kind: { added: "Added", changed: "Changed", removed: "Removed" },
    typeTag: { image: "Image", binary: "Binary" },
    image: {
      before: "Before",
      after: "After",
      added: "Added",
      removed: "Removed",
      missing: "Image unavailable",
      loading: "Loading image…",
    },
  },
  members: {
    title: "Members",
    empty:
      "No standing members yet. Moderators find their own helpers; add anyone who should always stay on the project here.",
    add: "Add member",
    save: "Save",
    cancel: "Cancel",
    change: (name) => `Edit ${name}`,
    name: "Name",
    namePlaceholder: "Lowercase, e.g. mira",
    nameRule:
      "Use lowercase letters, digits, and hyphens (-). Start with a letter, don't end with a hyphen, up to 24 characters.",
    nameTaken: "This name is already taken.",
    role: "Role",
    rolePlaceholder: "e.g. desktop app, review",
    roleNeeded: "Describe their role — moderators use it to assign work.",
    engine: "Engine",
    engineMissing: (engine, missing) => `${engine}: ${missing}`,
    listSeparator: "; ",
    model: "Model",
    defaultModel: (model) => (model ? `Default (${model})` : "Default"),
    leave: "Remove from project",
    leaveTitle: (name) => `Remove ${name} from the project?`,
    leaveNote: "Their current work will stop, their comments will remain, and they can no longer be mentioned.",
  },
  settings: {
    title: "Settings",
    app: "This computer",
    theme: "Appearance",
    themes: { system: "System", light: "Light", dark: "Dark" },
    notify: "Notifications",
    notifyNote: "When a post is waiting for you, stops, or is solved",
    notifyBlocked: `Your Mac does not allow ${NAME} to notify you. Allow it in System Settings, under Notifications`,
    update: {
      label: "Updates",
      check: "Check for updates",
      checking: "Checking…",
      latest: "Up to date",
      noneYet: "There is no new version yet",
      install: "Update and restart",
      installNote: (version) =>
        `Version ${version} is ready. The window closes and opens again; members lose none of their work.`,
      downloading: (percent) => (percent === null ? "Downloading…" : `Downloading ${percent}%`),
      restarting: "Restarting…",
      checkFailed: "Could not check for updates. Is the network there?",
      installFailed: "The update did not work; this version goes on as before",
      retry: "Try again",
    },
    engines: "Engines",
    ready: "Ready",
    unusable: {
      notInstalled: {
        what: "Not found on this computer",
        todo: "Install it if you want to use it; otherwise ignore this",
      },
      signIn: {
        what: "Not signed in, or the sign-in expired",
        todo: "Sign in again on this computer if you want to use it; otherwise ignore this",
      },
      network: {
        what: "Its service cannot be reached",
        todo: "Check your network and proxy; if they are fine, look again in a while",
      },
      unknown: {
        what: "Gave no usable answer, cannot be used now",
        todo: "Look again in a while; if nothing changed, look at the details",
      },
    },
    core: "Background service",
    version: "Version",
    running: "Running for",
    formatFor: (ms) => formatSpanFor("en", ms),
    home: "Data folder",
    working: "Working now",
    people: (n) => (n === 0 ? "Nobody" : n === 1 ? "1 member" : `${n} members`),
    stop: "Stop",
    stopNote: "All members stop, and go on once it is started again",
    stopTitle: "Stop the background service?",
    stopWorking: (n) =>
      `${n === 1 ? "1 member is" : `${n} members are`} working. They stop where they are and go on by themselves once it is started again. Until then you get no notifications.`,
    stopIdle: "Nobody is working. While it is stopped, posts do not move on and you get no notifications.",
    cancel: "Cancel",
    stopping: "Stopping…",
    stopped: "The background service is stopped",
    stoppedNote: "Start it, or open Quattro again, and members go on",
    start: "Start",
  },
  wechat: {
    title: "WeChat",
    oldQuattroNote:
      "If the old Quattro is connected to WeChat too, scanning here may sign it out; if it does, scan again there.",
    connectLabel: "Connect WeChat",
    connectNote: "Receive posts that wait for you and reply from WeChat while away",
    connect: "Connect",
    starting: "Preparing QR code…",
    startingNote: "Hold on, the QR code will appear in a moment",
    scan: "Scan with WeChat to connect",
    scanNote: "Scan with WeChat on your phone; a new QR code appears automatically if it expires",
    qrAlt: "QR code to connect WeChat",
    confirm: "Scanned — confirm on your phone",
    confirmNote: "Tap confirm in WeChat to continue",
    code: "Enter the number shown on your phone",
    codeNote: "WeChat asks for this verification number",
    codeInput: "Verification code",
    codePlaceholder: "Enter number",
    submitCode: "Confirm",
    cancel: "Cancel",
    enabled: "Notifications and replies",
    usage: "In WeChat, send ? for the list, #12 text to reply, + text for a new post",
    waits: (count) =>
      `${count === 1 ? "1 message waits" : `${count} messages wait`} to go to WeChat — write anything to it there first (even a .), as nothing can be sent before your first message`,
    disconnect: "Disconnect",
    disconnectNote: "Remove this WeChat account; you will need to scan again to reconnect",
    disconnectTitle: "Disconnect WeChat?",
    disconnectConfirm:
      "Posts will stop going to WeChat and replies there will not arrive. You will need to scan again to reconnect.",
    expired: "WeChat login expired",
    expiredNote: "Scan again to reconnect WeChat",
    reconnect: "Connect again",
  },
  folder: {
    missing: "Folder is missing",
    missingAt: (path) => `Folder is missing: ${path}`,
    choose: "Choose folder",
    refused: (message) => message,
  },
  removeProject: {
    action: "Remove",
    title: (name) => `Remove “${name}”?`,
    note: "This only removes it from Quattro — nothing in the folder is touched. Adding the same folder again brings back its old posts.",
    working: (n) => `${n === 1 ? "1 member is" : `${n} members are`} working right now. Continuing will stop them.`,
    workingUnknown: "Members are working right now. Continuing will stop them.",
    confirm: "Remove",
    stopAndConfirm: "Stop and remove",
    cancel: "Cancel",
  },
  stop: {
    stopped: "Stopped — send a message to continue.",
    quota: "usage limit reached",
    missing: "folder is missing",
    because: (why) => `Stopped · ${why}`,
    later: "you can resume once the limit resets",
    line: (what, todo) => `${what}. ${todo}`,
    own: "Details",
    ownClose: "Hide details",
    trouble: {
      disk: { what: () => "the disk is full", todo: "Free up some space, then press Resume" },
      folder: {
        what: () => "the member's working folder could not be prepared",
        todo: "Press Resume to try again; if it stops again, reply and ask the moderator to look into it",
      },
      tooLong: {
        what: () => "the conversation or its attachments are too large for the engine",
        todo: "Resume will probably stop again; better to start a new post with what matters",
      },
      refused: {
        what: (engine) => `${engine ?? "the engine"} refused to go on with this`,
        todo: "Reply in other words",
      },
      trust: {
        what: (engine) => `${engine ?? "the engine"} does not trust this folder yet`,
        todo: "Press Resume to try again; if it stops again, open it once in the folder named in the details and choose to trust it",
      },
      notInstalled: {
        what: (engine) => `${engine ?? "the engine"} was not found on this computer`,
        todo: "Install it, then press Resume",
      },
      pay: {
        what: (engine) => `the ${engine ?? "engine"} account is out of credit, or its plan does not cover this`,
        todo: "Add credit or change the plan, then press Resume",
      },
      model: {
        what: () => "the member's model cannot be used right now",
        todo: "Press Resume to try again; if it stops again, a standing member's model can be changed under Members",
      },
      service: {
        what: (engine) => `the ${engine ?? "engine"} service has a problem, nothing on your side`,
        todo: "Press Resume in a while",
      },
      signIn: {
        what: (engine) => `${engine ?? "the engine"} is not signed in, or its sign-in expired`,
        todo: "Sign in again on this computer, then press Resume",
      },
      network: {
        what: () => "the engine's service cannot be reached over the network",
        todo: "Check your network and proxy, then press Resume",
      },
      cut: { what: () => "the member did not start, or was cut off midway", todo: "Press Resume to go on" },
      unknown: {
        what: () => "the engine failed in a way Quattro does not recognize",
        todo: "Press Resume to try again; if it stops again, look at the details",
      },
    },
  },
  retry: {
    away: (when) => `Cannot reach the service, trying again ${when}`,
    quota: (when) => `Usage limit reached, trying again ${when}`,
    now: "Try now",
    formatWhen: (ms, now) => formatRetryWhenFor("en", ms, now),
  },
  waits: { line: (n) => `Waiting for #${n} to be done`, open: (n) => `Open #${n}` },
  refusal: {
    invalid: "Invalid request. Please check your input and try again.",
    unknown: "Invalid session token. Please reconnect.",
    not_allowed: "This action is not allowed.",
    not_found: "The target item could not be found.",
    conflict: "This cannot be done right now.",
    gone: "These changes are no longer available.",
  },
  unreachable: "Not sent: could not reach the background service. Try again.",
  sectionName: (section) => sectionNameFor("en", section),
  formatTime: (ms, now) => formatTimeFor("en", ms, now, false),
  formatDateTime: (ms, now) => formatTimeFor("en", ms, now, true),
};

export function getText(locale: Locale = detectLocale()): Text {
  return locale === "en" ? EN : ZH;
}

export function useText(): Text {
  return getText();
}
