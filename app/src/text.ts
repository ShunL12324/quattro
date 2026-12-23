// Every word shown by the app, in Chinese and English. Kit parts hold no text of their own; pages
// read strings and formatters from here.
import { type Ms, type Refusal } from "@quattro/contract";

export type Locale = "zh" | "en";

export interface Text {
  locale: Locale;
  appName: string;
  boss: string;
  moderator: string;
  rail: {
    projects: string;
    addProject: string;
    emptyProjects: string;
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
    noPosts: string;
    postNotFound: string;
    backToHome: string;
  };
  home: {
    askPlaceholder: string;
    send: string;
    doing: string;
    done: string;
    more: (count: number) => string;
    pending: string;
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
    moreReplies: (count: number) => string;
    meta: (n: number, time: string, section?: string | null) => string;
  };
  refusal: Record<Refusal, string>;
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
        ? `${m}/${day}`
        : `${d.getFullYear()}/${m}/${day}`;
  return withClockOnOlder ? `${date} ${clock}` : date;
}

const ZH: Text = {
  locale: "zh",
  appName: "Quattro Next",
  boss: "你",
  moderator: "版主",
  rail: {
    projects: "本机",
    addProject: "添加项目文件夹",
    emptyProjects: "还没有项目",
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
    noPosts: "还没有帖子，在上方写一句话开始吧。",
    postNotFound: "找不到这个帖子。",
    backToHome: "返回首页",
  },
  home: {
    askPlaceholder: "说一句就能开帖，标题由版主补上",
    send: "发帖",
    doing: "进行中",
    done: "已解决",
    more: (count) => `还有 ${count} 条`,
    pending: "发送中…",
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
    moreReplies: (count) => `展开其余 ${count} 条回复`,
    meta: (n, time, section) => (section ? `#${n} · ${sectionNameFor("zh", section)} · ${time}` : `#${n} · ${time}`),
  },
  refusal: {
    invalid: "内容无效，请检查后重试。",
    unknown: "连接凭证无效，请重新连接。",
    not_allowed: "当前没有执行此操作的权限。",
    not_found: "目标对象不存在或已被移除。",
    conflict: "现在还不能这样做。",
  },
  sectionName: (section) => sectionNameFor("zh", section),
  formatTime: (ms, now) => formatTimeFor("zh", ms, now, false),
  formatDateTime: (ms, now) => formatTimeFor("zh", ms, now, true),
};

const EN: Text = {
  locale: "en",
  appName: "Quattro Next",
  boss: "You",
  moderator: "Moderator",
  rail: {
    projects: "This computer",
    addProject: "Add project folder",
    emptyProjects: "No projects yet",
  },
  window: {
    minimize: "Minimize",
    maximize: "Maximize",
    restore: "Restore",
    close: "Close window",
  },
  notice: {
    connecting: "Connecting to core…",
    reconnecting: "Reconnecting…",
    coreFailed: "Could not start the background service",
    retry: "Retry",
  },
  empty: {
    noProjects: "Choose a project folder to get started.",
    addProject: "Choose project folder",
    noPosts: "No posts yet. Ask something above to start.",
    postNotFound: "This post could not be found.",
    backToHome: "Back to home",
  },
  home: {
    askPlaceholder: "Say a line to start a post — the moderator titles it",
    send: "Post",
    doing: "In progress",
    done: "Solved",
    more: (count) => `${count} more`,
    pending: "Sending…",
  },
  post: {
    back: "Posts",
    reply: "Reply",
    replyPlaceholder: "Reply here",
    endPlaceholder: "Add a thought, or hand off something new",
    send: "Send",
    retry: "Retry",
    pending: "Sending…",
    members: "In this post",
    working: "Working",
    queued: "Queued",
    resting: "Resting",
    halted: "Paused until you write",
    failed: "Failed",
    failedWith: (reason) => `Failed: ${reason}`,
    solved: "Solved",
    noComments: "The moderator is reading this post.",
    moreReplies: (count) => `Show ${count} more replies`,
    meta: (n, time, section) => (section ? `#${n} · ${sectionNameFor("en", section)} · ${time}` : `#${n} · ${time}`),
  },
  refusal: {
    invalid: "Invalid request. Please check your input and try again.",
    unknown: "Invalid session token. Reconnecting…",
    not_allowed: "This action is not allowed.",
    not_found: "The target item could not be found.",
    conflict: "This cannot be done right now.",
  },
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
