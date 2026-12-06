// Text helpers: times, file names, plain-text previews of chat messages, what a member is doing.
// Everything that reads as language goes through i18n at the moment it is built, so it follows a
// language switch (the components that show it re-render through useTranslation).
import i18n, { currentLocale, tDynamic } from "../i18n";

// Intl formatters are costly to build (one per message made long chats slow to open): one set per
// locale, built on first use.
type Formatters = {
  hhmm: Intl.DateTimeFormat;
  full: Intl.DateTimeFormat;
  md: Intl.DateTimeFormat;
  ymd: Intl.DateTimeFormat;
  short: Intl.DateTimeFormat;
};
const formatters = new Map<string, Formatters>();
function fmt(): Formatters {
  const locale = currentLocale();
  let f = formatters.get(locale);
  if (!f) {
    f = {
      hhmm: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false }),
      full: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
      md: new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" }),
      ymd: new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }),
      short: new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" }),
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

/** A day divider: "今天 12月5日" / "Today, December 5", the year only when it is not this one. */
export const dayLabel = (iso: string) => {
  const d = valid(iso);
  if (!d) return iso.slice(0, 10);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const date = d.getFullYear() === today.getFullYear() ? fmt().md.format(d) : fmt().ymd.format(d);
  if (same(d, today)) return i18n.t("common:time.today", { date });
  if (same(d, yesterday)) return i18n.t("common:time.yesterday", { date });
  return date;
};

/** A reasoning effort as the engines name it ("high"), said in the app's language. */
export const effortLabel = (effort: string) => tDynamic(`common:effort.${effort}`) ?? effort;

export const fileName = (p: string) =>
  p
    .split(/[\\/]/)
    .pop()!
    .replace(/^\d{8}-\d{9}-/, "");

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

const base = (p: string) => p.trim().split(/[\\/]/).filter(Boolean).pop() ?? p;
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

/** The team's own commands (`quattro say`, …) that have a label. */
const TEAM = ["say", "ask", "read", "team", "card", "board", "guide", "recruit", "dismiss"] as const;

/** What the daemon writes on a run (and its member) a restart cut short: crate::model::INTERRUPTED. */
export const INTERRUPTED = "interrupted: the daemon stopped";

/** A run's error as shown: a restart in the app's language, an engine's own words as they are. */
export const runError = (error: string) => (error === INTERRUPTED ? i18n.t("activity:interrupted") : error);

/** What a member is doing, from the engine's last step ("Bash: cargo test" → "运行 cargo test"). */
export function activityLabel(a: string): string {
  const text = a.trim();
  if (text === INTERRUPTED) return i18n.t("activity:interrupted");
  if (!text || text === "starting") return i18n.t("activity:preparing");
  if (text === "thinking") return i18n.t("activity:thinking");
  if (text === "editing files") return i18n.t("activity:editingFiles");
  const m = text.match(/^([\w .-]+?):\s*(.*)$/);
  if (!m) return i18n.t("activity:musing");
  const [, tool, arg] = m;
  switch (toolKind(tool)) {
    case "read":
      return i18n.t("activity:read", { file: base(arg) });
    case "edit":
      return i18n.t("activity:edit", { file: base(arg) });
    case "search":
      return i18n.t("activity:search", { query: clip(arg, 24) });
    case "web":
      return i18n.t("activity:web");
    case "subtask":
      return i18n.t("activity:subtask");
    case "run": {
      // the first command of the pipeline, without cd and env assignments (the full one is in the tooltip)
      const cmd = (arg.replace(/^(\s*cd\s+("[^"]*"|\S+)\s*(&&|;)\s*)+/, "").split(/\s*(?:&&|\|\||[|;])\s*/)[0] ?? "")
        .replace(/^(\w+=\S*\s+)+/, "")
        .trim();
      const q = cmd.match(/^(?:\S*[\\/])?quattro(?:\.exe)?\s+(\w+)/);
      if (q) {
        const sub = TEAM.find((c) => c === q[1]);
        return i18n.t(sub ? `activity:team.${sub}` : "activity:team.other");
      }
      if (!cmd) return i18n.t("activity:runCommand");
      // the program by its name, its arguments as written
      const [prog, ...rest] = cmd.split(/\s+/);
      return i18n.t("activity:run", { command: clip([base(prog), ...rest].join(" "), 32) });
    }
    default:
      return `${tool} ${clip(arg, 24)}`.trim();
  }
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
