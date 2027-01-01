// System notices in the chat (messages from "system"). The daemon stores what happened as a code and
// its values (`meta`, written by crate::coded::Notice), with English text beside it for the agents;
// the app says it in its own language.
//
// Every code lives in NOTICES below: its values, how it reads and its icon. A code the daemon writes
// that is missing here, or here but not written by the daemon, fails `pnpm check` (check-i18n.mjs).
// Notices written before codes existed carry only their Chinese text: the known ones are recognised
// by their exact wording, anything else is shown as written.
import i18n from "../i18n";
import type { MemberRetry, Message } from "./api";

/** The values each notice carries (crate::coded::Notice). */
export interface NoticeParams {
  relay_failed: { group: string; computer: string; reason: string };
  member_joined: { by: string; member: string; engine: string; model?: string | null; role?: string };
  member_renamed: { by: string; from: string; to: string };
  member_left: { by: string; member: string };
  thread_closed: { by: string; thread: number; title: string; result: string | null; watches?: string[] };
  thread_merged: { by: string; thread: number; title: string; into: number; into_title: string; summary: string };
  thread_merge_asked: { by: string; thread: number; title: string; into: number; into_title: string };
  thread_merge_read: { by: string; thread: number; title: string };
  thread_started: { by: string; thread: number; title: string };
  thread_opened: { by: string; owner: string; goal: string };
  thread_owner: { by: string; member: string; before: string };
  thread_goal: { owner: string; goal: string };
  thread_ready: { owner: string; title: string; result: string | null };
  thread_gone: { owner: string; title: string };
  thread_still: { owner: string };
  same_files: { thread: number; title: string; files: string[]; more: number };
  message_stays: { id: number };
  desk_notes: { owner: string };
  message_moved: { id: number; title: string };
  message_taken_back: { id: number };
  message_moved_back: { id: number };
  fork_talk_only: { member: string; why: "long" | "cut" | "failed" };
  member_rejoined: { by: string; member: string; memory: boolean };
  chain_paused: { count: number };
  resume_turn: { member: string; since: string; seconds: number; paused: boolean; command: string | null };
  /** (`run`, `seconds`, `card`, `retry` and `tries`: not from an older daemon) */
  turn_failed: {
    member: string;
    error: string;
    run?: number;
    seconds?: number | null;
    card?: { id: number; title: string } | null;
    retry?: MemberRetry | null;
    tries?: number | null;
  };
  /** (`dropped`: `done` was given up, not finished; not from an older daemon) */
  card_ready: { done: number; dropped?: boolean; card: number; title: string; member: string | null };
  card_free: { done: number; dropped?: boolean; card: number; title: string; member: string };
  card_dropped: { card: number; title: string; member: string; by: string; reason: string };
  card_reopened: { card: number; title: string; member: string; by: string };
  card_assigned: { card: number; title: string; member: string };
  card_children_done: { card: number; title: string };
  reloaded: { member: string };
  library_renamed: { by: string; from: string; to: string };
  library_moved_to: { by: string; count: number; folder: string };
  library_batch_moved: { by: string; count: number };
  library_batch_renamed: { by: string; count: number };
  library_batch_removed: { by: string; count: number };
  library_batch_recovered: { by: string; count: number };
  library_batch_organized: { by: string; count: number };
  library_added: { by: string; name: string; summary: string };
  library_updated: { by: string; name: string; summary: string };
  library_removed: { by: string; name: string; summary: string };
  library_restored: { by: string; name: string; summary: string };
  leftovers_on_done: { card: number; member: string; items: string[] };
  leftovers_on_dismiss: { member: string; items: string[] };
  wake_time: { member: string; id: number; note: string; set: string; due: string; late: string | null; paused?: true };
  wake_condition: { member: string; id: number; note: string; at: string; checks: number; cmd: string; output: string };
  wake_failed: { member: string; id: number; note: string; why: string };
  wake_check_failing: {
    member: string;
    id: number;
    note: string;
    cmd: string;
    code: number;
    checks: number;
    output: string;
  };
  wake_report: { member: string; id: number; note: string; lines: string[] };
  wake_fault: { member: string; id: number; note: string; since: string; what: string; checks: number };
  wake_works: { member: string; id: number; note: string; from: string; to: string };
  wake_ended: { member: string; id: number; note: string; until: string };
  wake_gap: {
    member: string;
    notes: string[];
    from: string;
    to: string;
    cause: "stopped" | "asleep" | "paused" | null;
  };
  watches_on_dismiss: { member: string; watches: string[] };
}
type NoticeCode = keyof NoticeParams;
export type Notice = { [C in NoticeCode]: { code: C; params: NoticeParams[C] } }[NoticeCode];

/** Who did it, as the reader sees it ("boss" is the reader). */
const who = (name: string) => (name === "boss" ? i18n.t("common:role.you") : name);

/** Texts that may hold commas themselves, one after another. */
const listed = (texts: string[]) => texts.join(i18n.t("common:clauseSeparator"));

/** The first card a member's own note names ("#card-138: take sample 2 …" → "138"). */
const cardOf = (note: string) => note.match(/#card-(\d+)/)?.[1];

/** How each notice reads: one line, optional tone, and the full text on demand when the line leaves values out. */
export type NoticeTone = "bad" | "warn" | "";
const NOTICES: {
  [C in NoticeCode]: {
    icon: string;
    tone?: NoticeTone;
    text: (p: NoticeParams[C]) => string;
    detail?: (p: NoticeParams[C]) => string | undefined;
  };
} = {
  relay_failed: { icon: "offline", tone: "bad", text: (p) => i18n.t("notices:relay_failed", p) },
  member_joined: {
    icon: "invite",
    text: ({ by, member, engine, model, role }) => {
      const setup = model ? `${engine} · ${model}` : engine;
      return role
        ? i18n.t("notices:member_joined", { by: who(by), member, setup, role })
        : i18n.t("notices:member_joined", { by: who(by), member, setup, context: "plain" });
    },
  },
  member_renamed: {
    icon: "edit",
    text: ({ by, from, to }) => i18n.t("notices:member_renamed", { by: who(by), from, to }),
  },
  member_left: {
    icon: "leave",
    text: ({ by, member }) => i18n.t("notices:member_left", { by: who(by), member }),
  },
  thread_closed: {
    icon: "done",
    text: ({ by, title, result }) =>
      i18n.t("notices:thread_closed", {
        by: who(by),
        title,
        result: result ?? undefined,
        context: result ? "result" : undefined,
      }),
    detail: ({ watches }) =>
      watches?.length ? i18n.t("notices:watches_ended", { watches: listed(watches) }) : undefined,
  },
  thread_merged: {
    icon: "branch",
    text: ({ title, into_title }) => i18n.t("notices:thread_merged", { title, into: into_title }),
    detail: ({ summary }) => summary,
  },
  thread_merge_asked: {
    icon: "branch",
    text: ({ into_title }) => i18n.t("notices:thread_merge_asked", { into: into_title }),
  },
  thread_merge_read: { icon: "branch", text: ({ title }) => i18n.t("notices:thread_merge_read", { title }) },
  thread_opened: { icon: "done", text: (p) => i18n.t("notices:thread_opened", p) },
  thread_started: { icon: "branch", text: (p) => i18n.t("notices:thread_started", p) },
  thread_owner: { icon: "invite", text: (p) => i18n.t("notices:thread_owner", p) },
  thread_goal: { icon: "done", text: (p) => i18n.t("notices:thread_goal", p) },
  thread_ready: { icon: "done", text: (p) => i18n.t("notices:thread_ready", p) },
  thread_gone: { icon: "warning", tone: "warn", text: (p) => i18n.t("notices:thread_gone", p) },
  thread_still: { icon: "warning", tone: "warn", text: (p) => i18n.t("notices:thread_still", p) },
  same_files: {
    icon: "warning",
    tone: "warn",
    text: ({ title, files, more }) => i18n.t("notices:same_files", { title, count: files.length + more }),
    detail: ({ files, more }) => [...files, ...(more ? [`+${more}`] : [])].join("\n"),
  },
  message_stays: { icon: "done", text: (p) => i18n.t("notices:message_stays", p) },
  desk_notes: { icon: "book", text: (p) => i18n.t("notices:desk_notes", p) },
  message_moved: { icon: "done", text: (p) => i18n.t("notices:message_moved", p) },
  message_taken_back: { icon: "done", text: (p) => i18n.t("notices:message_taken_back", p) },
  message_moved_back: { icon: "done", text: (p) => i18n.t("notices:message_moved_back", p) },
  fork_talk_only: {
    icon: "fork",
    text: ({ member, why }) =>
      i18n.t("notices:fork_talk_only", { member, context: why === "failed" ? undefined : why }),
  },
  member_rejoined: {
    icon: "restore",
    text: ({ by, member, memory }) =>
      i18n.t("notices:member_rejoined", { by: who(by), member, context: memory ? undefined : "fresh" }),
  },
  chain_paused: {
    icon: "pause",
    tone: "warn",
    text: ({ count }) => i18n.t("notices:chain_paused", { count }),
  },
  resume_turn: {
    icon: "restore",
    text: ({ member, paused, seconds }) => {
      if (!paused) return i18n.t("notices:resume_turn", { member });
      const h = Math.floor(seconds / 3600),
        m = Math.floor(seconds / 60) % 60,
        s = seconds % 60;
      const duration = h
        ? i18n.t("chat:run.hm", { h, m })
        : m
          ? i18n.t("chat:run.ms", { m, s: String(s).padStart(2, "0") })
          : i18n.t("chat:run.s", { s });
      return i18n.t("notices:resume_turn_paused", { member, duration });
    },
    detail: ({ paused, command }) =>
      command ? i18n.t(paused ? "notices:pause_command" : "notices:resume_command", { command }) : "",
  },
  turn_failed: {
    icon: "error",
    tone: "bad",
    text: ({ member, error }) => i18n.t("notices:turn_failed", { member, error }),
  },
  card_ready: {
    icon: "tasks",
    text: ({ done, dropped, card, title, member }) =>
      member
        ? i18n.t(dropped ? "notices:card_ready_dropped" : "notices:card_ready", { done, card, title, member })
        : i18n.t(dropped ? "notices:card_ready_nobody_dropped" : "notices:card_ready_nobody", { done, card, title }),
  },
  card_free: {
    icon: "tasks",
    text: ({ done, dropped, card, title, member }) =>
      i18n.t(dropped ? "notices:card_free_dropped" : "notices:card_free", { done, card, title, member }),
  },
  card_dropped: {
    icon: "tasks",
    text: ({ card, title, by, reason }) => i18n.t("notices:card_dropped", { card, title, by: who(by), reason }),
  },
  card_reopened: {
    icon: "retry",
    text: ({ card, title, member, by }) => i18n.t("notices:card_reopened", { card, title, member, by: who(by) }),
  },
  card_assigned: {
    icon: "person",
    text: ({ card, title, member }) => i18n.t("notices:card_assigned", { card, title, member }),
  },
  card_children_done: {
    icon: "done",
    text: ({ card, title }) => i18n.t("notices:card_children_done", { card, title }),
  },
  reloaded: {
    icon: "retry",
    text: ({ member }) => i18n.t("notices:reloaded", { member }),
  },
  library_renamed: {
    icon: "edit",
    text: ({ by, from, to }) => i18n.t("notices:library_renamed", { by: who(by), from, to }),
  },
  library_moved_to: {
    icon: "folder",
    text: ({ by, count, folder }) =>
      i18n.t("notices:library_moved_to", { by: who(by), count, folder: folder || i18n.t("library:topLevel") }),
  },
  library_batch_moved: {
    icon: "forward",
    text: ({ by, count }) => i18n.t("notices:library_batch_moved", { by: who(by), count }),
  },
  library_batch_renamed: {
    icon: "edit",
    text: ({ by, count }) => i18n.t("notices:library_batch_renamed", { by: who(by), count }),
  },
  library_batch_removed: {
    icon: "trash",
    text: ({ by, count }) => i18n.t("notices:library_batch_removed", { by: who(by), count }),
  },
  library_batch_recovered: {
    icon: "undo",
    text: ({ by, count }) => i18n.t("notices:library_batch_recovered", { by: who(by), count }),
  },
  library_batch_organized: {
    icon: "layers",
    text: ({ by, count }) => i18n.t("notices:library_batch_organized", { by: who(by), count }),
  },
  library_added: {
    icon: "newFile",
    // a file without a summary (an image, a PDF) is named alone
    text: ({ by, name, summary }) =>
      summary
        ? i18n.t("notices:library_added", { by: who(by), name, summary })
        : i18n.t("notices:library_added_file", { by: who(by), name }),
  },
  library_updated: {
    icon: "book",
    text: ({ by, name, summary }) =>
      summary
        ? i18n.t("notices:library_updated", { by: who(by), name, summary })
        : i18n.t("notices:library_updated_file", { by: who(by), name }),
  },
  library_removed: {
    icon: "trash",
    text: ({ by, name }) => i18n.t("notices:library_removed", { by: who(by), name }),
  },
  leftovers_on_done: {
    icon: "warning",
    tone: "warn",
    text: ({ card, member, items }) => i18n.t("notices:leftovers_on_done", { card, member, items: listed(items) }),
  },
  leftovers_on_dismiss: {
    icon: "warning",
    tone: "warn",
    text: ({ member, items }) => i18n.t("notices:leftovers_on_dismiss", { member, items: listed(items) }),
  },
  // a member's own wake-up (`quattro wake`): its note is written for itself (paths, numbers), so the
  // line says only who is back and on which card; the note, and when or why it fired, on demand
  wake_time: {
    icon: "timer",
    text: ({ member, note }) => {
      const card = cardOf(note);
      return card ? i18n.t("notices:wake_back_card", { member, card }) : i18n.t("notices:wake_back", { member });
    },
    detail: ({ member, id, note, set, due, late, paused }) =>
      late
        ? i18n.t(paused ? "notices:wake_time_paused" : "notices:wake_time_late", { member, id, note, due, fired: late })
        : i18n.t("notices:wake_time", { member, id, note, set, due }),
  },
  wake_condition: {
    icon: "clock",
    text: ({ member, note }) => {
      const card = cardOf(note);
      return card ? i18n.t("notices:wake_met_card", { member, card }) : i18n.t("notices:wake_met", { member });
    },
    detail: ({ member, id, note, at, checks }) =>
      i18n.t("notices:wake_condition", { member, id, note, at, count: checks }),
  },
  wake_failed: {
    icon: "error",
    tone: "bad",
    text: ({ member, note }) => {
      const card = cardOf(note);
      return card ? i18n.t("notices:wake_lost_card", { member, card }) : i18n.t("notices:wake_lost", { member });
    },
    detail: ({ member, id, note, why }) => i18n.t("notices:wake_failed", { member, id, note, why }),
  },
  wake_check_failing: {
    icon: "warning",
    tone: "warn",
    text: ({ member }) => i18n.t("notices:wake_failing", { member }),
    detail: ({ member, id, note, cmd, code, checks }) =>
      i18n.t("notices:wake_check_failing", { member, id, note, cmd, code, count: checks }),
  },
  wake_report: {
    icon: "clock",
    text: ({ member }) => i18n.t("notices:wake_said", { member }),
    detail: ({ member, id, note, lines }) => i18n.t("notices:wake_report", { member, id, note, lines: listed(lines) }),
  },
  wake_fault: {
    icon: "warning",
    tone: "warn",
    text: ({ member }) => i18n.t("notices:wake_failing", { member }),
    detail: ({ member, id, note, since, what, checks }) =>
      i18n.t("notices:wake_fault", { member, id, note, since, what, count: checks }),
  },
  wake_works: {
    icon: "clock",
    text: ({ member }) => i18n.t("notices:wake_again", { member }),
    detail: ({ member, id, note, from, to }) => i18n.t("notices:wake_works", { member, id, note, from, to }),
  },
  wake_ended: {
    icon: "clock",
    text: ({ member }) => i18n.t("notices:wake_over", { member }),
    detail: ({ member, id, note, until }) => i18n.t("notices:wake_ended", { member, id, note, until }),
  },
  wake_gap: {
    icon: "warning",
    tone: "warn",
    text: ({ member, from, to }) => i18n.t("notices:wake_gap", { member, from, to }),
    detail: ({ notes, cause }) =>
      i18n.t("notices:wake_gap_detail", { notes: listed(notes), context: cause ?? undefined }),
  },
  watches_on_dismiss: {
    icon: "warning",
    tone: "warn",
    text: ({ member, watches }) => i18n.t("notices:watches_on_dismiss", { member, count: watches.length }),
    detail: ({ watches }) => i18n.t("notices:watches_for_lead", { watches: listed(watches) }),
  },
  library_restored: {
    icon: "history",
    text: ({ by, name }) => i18n.t("notices:library_restored", { by: who(by), name }),
  },
};

const isCode = (code: unknown): code is NoticeCode => typeof code === "string" && code in NOTICES;

// the exact Chinese the daemon wrote before notices had codes (app.rs, scheduler.rs before e4d27f5)
const LEGACY: [RegExp, (m: RegExpMatchArray) => Notice][] = [
  [
    // "{by} 把 {name}（{engine}[, {model}]）加入了群：{role}"
    /^(\S+) 把 (\S+)（([^）,]+)(?:, ([^）]+))?）加入了群：(.*)$/s,
    (m) => ({ code: "member_joined", params: { by: m[1], member: m[2], engine: m[3], model: m[4], role: m[5] } }),
  ],
  [/^(\S+) 让 (\S+) 离开了群$/, (m) => ({ code: "member_left", params: { by: m[1], member: m[2] } })],
  [
    /^老板上次发言后，成员之间已经连续互相叫醒 (\d+) 次，团队先停下了；老板发言后会继续。$/,
    (m) => ({ code: "chain_paused", params: { count: Number(m[1]) } }),
  ],
  [
    /^(\S+) 这一轮失败了：(.*)。发给它的消息还在，给它发消息或在成员页重试即可继续。$/s,
    (m) => ({ code: "turn_failed", params: { member: m[1], error: m[2] } }),
  ],
];

/** What a system message says happened, or null when it is not a known notice. */
export function noticeOf(m: Pick<Message, "text" | "meta">): Notice | null {
  if (m.meta && isCode(m.meta.code)) return m.meta as Notice;
  for (const [re, make] of LEGACY) {
    const hit = m.text.match(re);
    if (hit) return make(hit);
  }
  return null;
}

/** The notice in the app's language (a message without a known notice: its own text). */
export function noticeText(m: Pick<Message, "text" | "meta">): string {
  const n = noticeOf(m);
  return n ? (NOTICES[n.code].text as (p: Notice["params"]) => string)(n.params) : m.text;
}

/** A notice's full text when its line leaves values out (a wake-up's note), else null. */
export function noticeDetail(n: Notice | null): string | null {
  const detail = n && (NOTICES[n.code].detail as ((p: Notice["params"]) => string | undefined) | undefined);
  return (n && detail?.(n.params)) ?? null;
}

/** A notice's icon: what happened, at a glance. */
export const noticeIcon = (n: Notice | null) => (n ? NOTICES[n.code].icon : "bell");

/** A notice's semantic tone ("bad" for failures, "warn" for cautions, "" for neutral). */
export const noticeTone = (n: Notice | null): NoticeTone => (n ? (NOTICES[n.code].tone ?? "") : "");

/** What kind of event a notice is, in words (派发任务, 定时叫醒 …): the first line of its tip. */
export const noticeKind = (n: Notice | null) => i18n.t(`notices:kind.${n ? n.code : "plain"}`);
