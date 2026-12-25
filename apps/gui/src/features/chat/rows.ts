// The conversation as the rows of its virtual list: a day's divider, a message, or a run of ordinary
// events folded into one 'N 条动态' line. Each row has a key that stays the same while it is the same
// row, so its measured height and the reading position follow it when older messages arrive above.
import type { Message } from "../../lib/api";
import { dayKey } from "../../lib/format";
import { noticeOf } from "../../lib/notice";
import { DEFAULT_CHAT_SIZE } from "../../lib/prefs";

export type Row =
  /** The day's divider before `m`, its first message. */
  | { kind: "day"; key: string; m: Message }
  /** One message (an event from the app is one quiet line). `tight`: an event right under another. */
  | { kind: "message"; key: string; m: Message; tight: boolean }
  /** Consecutive ordinary events of one day, 2 or more, folded into one line. */
  | { kind: "events"; key: string; items: Message[]; tight: boolean }
  /** What one member said while working, between two messages. */
  | { kind: "asides"; key: string; items: Message[]; tight: boolean };

/** Notices that keep a line of their own: a failure and what came of a thread (they have actions), and the
 *  paused team, which waits for the boss. */
const HELD = ["turn_failed", "thread_closed", "thread_started", "chain_paused"];

/** An ordinary event: an app notice that asks nothing of the boss. */
const ordinary = (m: Message) => m.kind === "system" && !HELD.includes(noticeOf(m)?.code ?? "");

/** What a message's row goes by: the id it was first shown under. */
export const keyOf = (m: Message) => m.local ?? m.id;

export function buildRows(shown: Message[]): Row[] {
  const rows: Row[] = [];
  let run: Message[] = [];
  // by member, so those at work side by side keep a line each
  const asides = new Map<string, Message[]>();
  // events sit closer together than messages (design .event-line + .event-line)
  const isEvent = (r: Row | undefined) =>
    r?.kind === "events" || r?.kind === "asides" || (r?.kind === "message" && r.m.kind === "system");
  const push = (row: Row) => {
    if (row.kind !== "day") row.tight = isEvent(row) && isEvent(rows[rows.length - 1]);
    rows.push(row);
  };
  const flush = () => {
    if (run.length > 1) push({ kind: "events", key: `g${run[0].id}`, items: run, tight: false });
    else if (run.length) push({ kind: "message", key: `m${run[0].id}`, m: run[0], tight: false });
    run = [];
    for (const items of asides.values()) push({ kind: "asides", key: `s${items[0].id}`, items, tight: false });
    asides.clear();
  };
  let day = "";
  for (const m of shown) {
    const d = dayKey(m.created_at);
    if (d !== day) {
      flush();
      day = d;
      push({ kind: "day", key: `d${keyOf(m)}`, m });
    }
    if (m.kind === "aside") {
      const said = asides.get(m.sender);
      if (said) said.push(m);
      else asides.set(m.sender, [m]);
      continue;
    }
    if (ordinary(m)) {
      run.push(m);
      continue;
    }
    flush();
    push({ kind: "message", key: `m${keyOf(m)}`, m, tight: false });
  }
  flush();
  return rows;
}

/** Said between members, not to the boss (quieter, and folded when long). */
export const betweenMembers = (m: Message, names: ReadonlySet<string>) =>
  m.kind === "chat" && m.sender !== "boss" && !m.mentions.includes("boss") && m.mentions.some((n) => names.has(n));
/** The height such a message is folded to, and how much more it must have to be worth folding (px). */
export const FOLDED = 132;
export const FOLD_SPARE = 40;

/** Whether a row shows message `id` (a folded run holds several). */
export const rowHas = (row: Row, id: number) =>
  row.kind === "events" || row.kind === "asides"
    ? row.items.some((m) => m.id === id)
    : row.kind === "message" && row.m.id === id;

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const WIDE = /[⺀-鿿豈-﫿＀-￯]/g;

/**
 * A first guess at a row's height (px, with the space above it), from its data and the current chat
 * font size: close enough that the scrollbar, paging and end-pinning behave before each row has been
 * drawn and measured once. `folds`: a long text is folded.
 */
export function estimateRow(row: Row, width: number, chatSize = DEFAULT_CHAT_SIZE, folds = false): number {
  const gap = row.kind !== "day" && row.tight ? 4 : 24;
  if (row.kind !== "message") return gap + 28;
  const m = row.m;
  if (m.kind === "system") return gap + 28;
  const own = m.sender === "boss";
  // matches design/css/tokens.css --line-chat: calc(var(--chat-size) * 1.5 + 1px)
  const line = chatSize * 1.5 + 1;
  // a line holds about one wide character per chatSize px, or two narrow ones
  const perLine = Math.max(8, ((own ? width * 0.86 : width - 48) - 24) / chatSize);
  let lines = 0;
  for (const para of (m.text || "").split("\n")) {
    const wide = para.match(WIDE)?.length ?? 0;
    lines += Math.max(1, Math.ceil((wide + (para.length - wide) / 2) / perLine));
  }
  const text = folds && lines * line > FOLDED + FOLD_SPARE ? FOLDED + 26 : lines * line;
  let h = gap + (own ? 16 + 24 : 26) + text;
  if (m.kind === "ask") h += 220;
  for (const a of m.attachments) h += IMAGE.test(a) ? 300 : 44;
  h += ((m.text || "").match(/!\[[^\]]*\]\(attachment:/g)?.length ?? 0) * 300;
  return Math.round(h);
}
