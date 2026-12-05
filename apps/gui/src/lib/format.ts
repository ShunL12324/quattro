// Text helpers: times, file names, plain-text previews of chat messages, effort labels.

export const EFFORT_CN: Record<string, string> = {
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "很高",
  max: "最高",
  ultra: "极限",
};

// formatters are built once (building one per message is what made long chats slow to open)
const HHMM = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit", hour12: false });
const FULL = new Intl.DateTimeFormat([], { dateStyle: "medium", timeStyle: "short" });

export const hhmm = (iso: string) => {
  const d = new Date(iso);
  return isNaN(+d) ? iso.slice(11, 16) : HHMM.format(d);
};

/** Date and time in full (a timestamp's tooltip). */
export const fullTime = (iso: string) => {
  const d = new Date(iso);
  return isNaN(+d) ? iso : FULL.format(d);
};

export const dayLabel = (iso: string) => {
  const d = new Date(iso);
  if (isNaN(+d)) return iso.slice(0, 10);
  const today = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return same(d, today)
    ? `今天 ${md}`
    : same(d, y)
      ? `昨天 ${md}`
      : d.getFullYear() === today.getFullYear()
        ? md
        : `${d.getFullYear()}年${md}`;
};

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
  plain(m.text, keepBoss) || (m.attachments?.length ? m.attachments.map(fileName).join("、") : "");

const base = (p: string) => p.trim().split(/[\\/]/).filter(Boolean).pop() ?? p;
const clip = (s: string, n = 40) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** The team's own commands, said as what they do. */
const QUATTRO: Record<string, string> = {
  say: "在发消息",
  ask: "在向你提问",
  read: "在看群消息",
  team: "在看团队",
  card: "在更新看板",
  board: "在看看板",
  guide: "在查用法",
  recruit: "在招人",
  dismiss: "在让成员离开",
};

/** What a member is doing, from the engine's last step ("Bash: cargo test" → "运行 cargo test"). */
export function activityLabel(a: string): string {
  const text = a.trim();
  if (!text || text === "starting") return "准备中";
  if (text === "thinking") return "在思考";
  if (text === "editing files") return "在改文件";
  const m = text.match(/^([\w .-]+?):\s*(.*)$/);
  if (!m) return "在整理思路";
  const [, tool, arg] = m;
  const t = tool.toLowerCase();
  // tool names differ by engine (Claude: Read/Edit/Bash; Codex: shell; Antigravity: view_file/run_command/…)
  if (["read", "read_file", "view_file", "view_code_item", "view_file_outline"].includes(t)) return `读 ${base(arg)}`;
  if (
    [
      "edit",
      "write",
      "multiedit",
      "notebookedit",
      "edit_file",
      "write_file",
      "write_to_file",
      "replace_file_content",
      "multi_replace_file_content",
    ].includes(t)
  )
    return `改 ${base(arg)}`;
  if (["grep", "glob", "search", "grep_search", "find_by_name", "codebase_search", "list_dir"].includes(t))
    return `搜索 ${clip(arg, 24)}`;
  if (["bash", "shell", "powershell", "run_command"].includes(t)) {
    // the first command of the pipeline, without cd and env assignments (the full one is in the tooltip)
    const cmd = (arg.replace(/^(\s*cd\s+("[^"]*"|\S+)\s*(&&|;)\s*)+/, "").split(/\s*(?:&&|\|\||[|;])\s*/)[0] ?? "")
      .replace(/^(\w+=\S*\s+)+/, "")
      .trim();
    const q = cmd.match(/^(?:\S*[\\/])?quattro(?:\.exe)?\s+(\w+)/);
    if (q) return QUATTRO[q[1]] ?? "在协调团队";
    if (!cmd) return "运行命令";
    // the program by its name, its arguments as written
    const [prog, ...rest] = cmd.split(/\s+/);
    return `运行 ${clip([base(prog), ...rest].join(" "), 32)}`;
  }
  if (t === "webfetch" || t === "websearch" || t === "web search") return "查资料";
  if (t === "task" || t === "agent") return "派出子任务";
  return `${tool} ${clip(arg, 24)}`.trim();
}

/** "1 分 20 秒" / "45 秒" */
export function elapsedLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`;
}
