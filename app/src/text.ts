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
    failed: string;
    solved: string;
    noComments: string;
    moreReplies: (count: number) => string;
    meta: (n: number, time: string, section?: string | null) => string;
  };
  refusal: Record<Refusal, string>;
  formatTime: (ms: Ms, now?: Ms) => string;
}

function detectLocale(): Locale {
  if (typeof navigator === "undefined") return "zh";
  const lang = (navigator.language || "zh").toLowerCase();
  return lang.startsWith("zh") ? "zh" : "en";
}

function formatTimeFor(locale: Locale, ms: Ms, now = Date.now()): string {
  const diffSec = Math.floor((now - ms) / 1000);
  if (diffSec >= 0 && diffSec < 60) return locale === "zh" ? "刚刚" : "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin >= 1 && diffMin < 60) return locale === "zh" ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  const d = new Date(ms);
  const t = new Date(now);
  const sameDay = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}`;
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return locale === "zh" ? `${m}月${day}日 ${hh}:${mm}` : `${m}/${day} ${hh}:${mm}`;
}

const ZH: Text = {
  locale: "zh",
  appName: "Quattro Next",
  boss: "你",
  moderator: "版主",
  rail: {
    projects: "项目",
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
    askPlaceholder: "问一句或交代一件事…",
    send: "发布",
    doing: "进行中",
    done: "已解决",
    more: (count) => `还有 ${count} 条`,
    pending: "发送中…",
  },
  post: {
    back: "返回",
    reply: "回复",
    replyPlaceholder: "写下回复…",
    endPlaceholder: "继续补充或提问…",
    send: "发送",
    retry: "重试",
    pending: "发送中…",
    members: "参与成员",
    working: "正在工作",
    queued: "排队中",
    resting: "空闲",
    failed: "执行失败",
    solved: "已解决",
    noComments: "版主正在看这个帖子",
    moreReplies: (count) => `展开其余 ${count} 条回复`,
    meta: (n, time, section) => (section ? `#${n} · ${section} · ${time}` : `#${n} · ${time}`),
  },
  refusal: {
    invalid: "内容无效，请检查后重试。",
    unknown: "连接凭证无效，请重新连接。",
    not_allowed: "当前没有执行此操作的权限。",
    not_found: "目标对象不存在或已被移除。",
  },
  formatTime: (ms, now) => formatTimeFor("zh", ms, now),
};

const EN: Text = {
  locale: "en",
  appName: "Quattro Next",
  boss: "You",
  moderator: "Moderator",
  rail: {
    projects: "Projects",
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
    askPlaceholder: "Ask a question or start a post…",
    send: "Post",
    doing: "In progress",
    done: "Solved",
    more: (count) => `${count} more`,
    pending: "Sending…",
  },
  post: {
    back: "Back",
    reply: "Reply",
    replyPlaceholder: "Write a reply…",
    endPlaceholder: "Add a reply to the post…",
    send: "Send",
    retry: "Retry",
    pending: "Sending…",
    members: "Members",
    working: "Working",
    queued: "Queued",
    resting: "Resting",
    failed: "Failed",
    solved: "Solved",
    noComments: "The moderator is reading this post.",
    moreReplies: (count) => `Show ${count} more replies`,
    meta: (n, time, section) => (section ? `#${n} · ${section} · ${time}` : `#${n} · ${time}`),
  },
  refusal: {
    invalid: "Invalid request. Please check your input and try again.",
    unknown: "Invalid session token. Reconnecting…",
    not_allowed: "This action is not allowed.",
    not_found: "The target item could not be found.",
  },
  formatTime: (ms, now) => formatTimeFor("en", ms, now),
};

export function getText(locale: Locale = detectLocale()): Text {
  return locale === "en" ? EN : ZH;
}

export function useText(): Text {
  return getText();
}
