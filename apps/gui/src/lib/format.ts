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

export const hhmm = (iso: string) => {
  const d = new Date(iso);
  return isNaN(+d)
    ? iso.slice(11, 16)
    : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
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
