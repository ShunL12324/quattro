// Text helpers: times, file names, plain-text previews of chat messages, what a member is doing.
// Everything that reads as language goes through i18n at the moment it is built, so it follows a
// language switch (the components that show it re-render through useTranslation).
import i18n, { currentLocale, tDynamic } from "../i18n";

// Intl formatters are costly to build (one per message made long chats slow to open): one set per
// locale, built on first use.
interface Formatters {
  hhmm: Intl.DateTimeFormat;
  full: Intl.DateTimeFormat;
  md: Intl.DateTimeFormat;
  ymd: Intl.DateTimeFormat;
  short: Intl.DateTimeFormat;
  named: Intl.DateTimeFormat;
}
const formatters = new Map<string, Formatters>();
function fmt(): Formatters {
  const locale = currentLocale();
  let f = formatters.get(locale);
  if (!f) {
    f = {
      hhmm: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false }),
      full: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", hour12: false }),
      md: new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" }),
      ymd: new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }),
      short: new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" }),
      named: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
    };
    formatters.set(locale, f);
  }
  return f;
}

const valid = (iso: string) => {
  const d = new Date(iso);
  return isNaN(+d) ? null : d;
};

export const hhmm = (iso: string) => {
  const d = valid(iso);
  return d ? fmt().hhmm.format(d) : iso.slice(11, 16);
};

/** Date and time in full (a timestamp's tooltip). */
export const fullTime = (iso: string) => {
  const d = valid(iso);
  return d ? fmt().full.format(d) : iso;
};

/** The time today, the short date (12/5) before. */
export const shortWhen = (iso: string) => {
  const d = valid(iso);
  if (!d) return iso.slice(0, 10);
  return d.toDateString() === new Date().toDateString() ? fmt().hhmm.format(d) : fmt().short.format(d);
};

/** The time today, a named local date ("Jan 1" / "1月1日") before — never a slash date that reads like progress. */
export const namedWhen = (iso: string) => {
  const d = valid(iso);
  if (!d) return iso.slice(0, 10);
  return d.toDateString() === new Date().toDateString() ? fmt().hhmm.format(d) : fmt().named.format(d);
};

/** When a next automatic try comes: HH:MM today, or a named local date with HH:MM on another day. */
const retryTime = (iso: string) => {
  const d = valid(iso);
  if (!d) return hhmm(iso);
  const f = fmt();
  return d.toDateString() === new Date().toDateString() ? f.hhmm.format(d) : `${f.named.format(d)} ${f.hhmm.format(d)}`;
};

/** "Tries again at 14:35" (or with "(2 of 5)" when `count` is given). */
export const triesAgainText = (at: string, count?: { n: number; of: number } | null) => {
  const time = retryTime(at);
  return count
    ? i18n.t("chat:notice.triesAgainCount", { time, n: count.n, of: count.of })
    : i18n.t("chat:notice.triesAgain", { time });
};

/** A timestamp's local day ("2026-12-5"), for telling days apart without formatting them. Kept per
 *  timestamp: a long chat compares every row with the one before it on each render. Without a limit, as
 *  the messages are held as long: one smaller than the chat was emptied and filled again on every pass. */
const dayKeys = new Map<string, string>();
const localDay = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
export const dayKey = (iso: string) => {
  let key = dayKeys.get(iso);
  if (key === undefined) {
    const d = valid(iso);
    key = d ? localDay(d) : iso.slice(0, 10);
    dayKeys.set(iso, key);
  }
  return key;
};

/** Built labels, by language, today and the day: "today" moves at midnight, so it is part of the key. */
const dayLabels = new Map<string, string>();

/** A day divider: "今天 12月5日" / "Today, December 5", the year only when it is not this one. */
export const dayLabel = (iso: string) => {
  const d = valid(iso);
  if (!d) return iso.slice(0, 10);
  const today = new Date();
  const cacheKey = `${i18n.language}|${localDay(today)}|${dayKey(iso)}`;
  const cached = dayLabels.get(cacheKey);
  if (cached !== undefined) return cached;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const date = d.getFullYear() === today.getFullYear() ? fmt().md.format(d) : fmt().ymd.format(d);
  const label = same(d, today)
    ? i18n.t("common:time.today", { date })
    : same(d, yesterday)
      ? i18n.t("common:time.yesterday", { date })
      : date;
  if (dayLabels.size >= 2000) dayLabels.clear();
  dayLabels.set(cacheKey, label);
  return label;
};

/** A reasoning effort as the engines name it ("high"), said in the app's language. */
export const effortLabel = (effort: string) => tDynamic(`common:effort.${effort}`) ?? effort;

export const fileName = (p: string) =>
  p
    .split(/[\\/]/)
    .pop()!
    .replace(/^\d{8}-\d{9}-/, "");

/** The files' names, each file once; those of the same name with as much of their folder as tells them apart. */
export function fileNames(paths: string[]): string[] {
  const parts = [...new Set(paths.map((p) => p.replace(/\\/g, "/")))].map((p) => p.split("/"));
  const tail = (p: string[], n: number) => p.slice(-n).join("/");
  return parts.map((p) => {
    let n = 1;
    while (n < p.length && parts.some((q) => q !== p && tail(q, n) === tail(p, n))) n++;
    return n === 1 ? fileName(p[p.length - 1]) : tail(p, n);
  });
}

/** A decision's prompt with its files linked as kept by the group. The message's text is the prompt
 *  and then one `- X: …` line per option; a daemon before 0.1.24 rewrote local file links to
 *  `attachment:` names in that text only, so the prompt is read back from it. */
export function askPrompt(m: { text: string; ask?: { prompt: string; options: unknown[] } | null }): string {
  const ask = m.ask;
  if (!ask) return m.text;
  const lines = m.text.split("\n");
  const n = ask.options.length;
  const tail = lines.slice(lines.length - n);
  if (!n || lines.length <= n || !tail.every((l) => l.startsWith("- "))) return ask.prompt;
  return lines.slice(0, -n).join("\n").trimEnd();
}

/** A title cut to about `max` characters (whole code points), ending on a word for Latin text, with
 *  an ellipsis when cut (design/js/pages/main.js ref()). */
export function shortTitle(title: string, max = 20): string {
  const text = title.trim().replace(/\s+/g, " ");
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  let short = chars.slice(0, max).join("");
  if (/[a-z]/i.test(chars[max])) short = short.replace(/\s+[a-z]{1,6}$/i, "");
  return `${short.trimEnd()}…`;
}

/** A message as one calm line of text for previews: no markdown syntax, optional @boss strip. */
export const plain = (t: string, keepBoss = false) =>
  t
    .replace(/```[\s\S]*?```/g, " ")
    .replace(keepBoss ? /(?!)/ : /@boss\b\s*/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\|?[\s:|-]+\|[\s:|-]*$/gm, " ")
    .replace(/#card-(\d+)/g, "#$1")
    .replace(/[*`~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const previewText = (m: { text: string; attachments?: string[] }, keepBoss = false) =>
  plain(m.text, keepBoss) ||
  (m.attachments?.length ? m.attachments.map(fileName).join(i18n.t("common:listSeparator")) : "");

const clip = (s: string, n = 40) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** What kind of step a tool call is, whatever the engine calls the tool. */
export type ToolKind = "read" | "edit" | "search" | "run" | "web" | "subtask" | "other";

// tool names differ by engine (Claude: Read/Edit/Bash; Codex: shell; Antigravity: view_file/run_command/…)
const TOOLS: Record<Exclude<ToolKind, "other">, string[]> = {
  read: ["read", "read_file", "view_file", "view_code_item", "view_file_outline"],
  edit: [
    "edit",
    "write",
    "multiedit",
    "notebookedit",
    "edit_file",
    "write_file",
    "write_to_file",
    "replace_file_content",
    "multi_replace_file_content",
  ],
  search: ["grep", "glob", "search", "grep_search", "find_by_name", "codebase_search", "list_dir"],
  run: ["bash", "shell", "powershell", "run_command"],
  web: ["webfetch", "websearch", "web search"],
  subtask: ["task", "agent"],
};

export function toolKind(tool: string): ToolKind {
  const t = tool.toLowerCase();
  return (Object.keys(TOOLS) as (keyof typeof TOOLS)[]).find((k) => TOOLS[k].includes(t)) ?? "other";
}

/** What the daemon writes on a run (and its member) a restart cut short: crate::model::INTERRUPTED. */
const INTERRUPTED = "interrupted: the daemon stopped";

/** A run's error as shown: a restart in the app's language, engine words without raw backtick marks. */
export const runError = (error: string) =>
  error === INTERRUPTED
    ? i18n.t("activity:interrupted")
    : error
        .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
        .replace(/`+([^`\n]+)`+/g, "$1")
        .replace(/`/g, "");

/** What a member is doing, from the engine's last step. A tool call shows as the engine names it
 *  ("Bash: cargo test", "mcp__playwright__browser_click"); the states around it in the app's language. */
export function activityLabel(a: string): string {
  const text = a.trim();
  if (text === INTERRUPTED) return i18n.t("activity:interrupted");
  if (!text || text === "starting") return i18n.t("activity:preparing");
  if (text === "thinking") return i18n.t("activity:thinking");
  if (text === "editing files") return i18n.t("activity:editingFiles");
  const m = text.match(/^([\w .-]+?):\s*(.*)$/);
  if (!m) return i18n.t("activity:musing");
  const [, tool, arg] = m;
  return arg ? `${tool}: ${clip(arg.replace(/\s+/g, " "), 80)}` : tool;
}

// ---------------------------------------------------------------- numbers and relative times

const numbers = new Map<string, Intl.NumberFormat>();
const relatives = new Map<string, Intl.RelativeTimeFormat>();
const cached = <T>(map: Map<string, T>, make: (locale: string) => T): T => {
  const locale = currentLocale();
  let f = map.get(locale);
  if (!f) map.set(locale, (f = make(locale)));
  return f;
};

/** A file size, one convention everywhere: binary units (1 KB = 1024 B), the locale's digits. */
export function fileSize(bytes: number): string {
  const num = cached(numbers, (l) => new Intl.NumberFormat(l, { maximumFractionDigits: 1 }));
  if (bytes < 1024) return `${num.format(bytes)} B`;
  if (bytes < 1024 * 1024) return `${num.format(bytes / 1024)} KB`;
  return `${num.format(bytes / (1024 * 1024))} MB`;
}

const SPANS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

/** How long ago (or until) a time is, in the app's language ("3 天前" / "3 days ago"); null when it is not a time. */
export function timeAgo(iso: string): string | null {
  const d = valid(iso);
  if (!d) return null;
  const secs = (d.getTime() - Date.now()) / 1000;
  const [unit, span] = SPANS.find(([, n]) => Math.abs(secs) >= n) ?? ["second", 1];
  const rtf = cached(relatives, (l) => new Intl.RelativeTimeFormat(l, { numeric: "auto", style: "short" }));
  return rtf.format(Math.round(secs / span), unit);
}

/** A member's role as shown: its own words, or for a lead without any, "the lead" in the app's language. */
export const roleLabel = (m: { role: string; is_lead: boolean }) =>
  m.role || (m.is_lead ? i18n.t("common:role.lead") : "");

/** A member's name as shown: the handle with a capital letter ("Kai"; its `@kai` stays as typed). */
export const shownName = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

interface Titled {
  title?: string;
  role: string;
  is_lead: boolean;
}
/** What stands beside a member's name: its job title, or its role until it has one. */
export const besideName = (m: Titled) => {
  const title = m.title || (m.is_lead ? i18n.t("common:role.lead") : "");
  return title ? `· ${title}` : roleLabel(m);
};

/** Whether what was typed after `@` begins a member's job title or a word of it. */
export const titleMatches = (m: { title?: string }, typed: string) =>
  !!typed && !!m.title && [m.title, ...m.title.split(" ")].some((w) => w.toLowerCase().startsWith(typed));

/** A member on one line: "Kai · Backend". */
export const nameAndTitle = (m: { name: string; title?: string }) =>
  m.title ? `${shownName(m.name)} · ${m.title}` : shownName(m.name);
