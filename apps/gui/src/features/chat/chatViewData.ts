import { useMemo, useState } from "react";

import type { Member, Message } from "../../lib/api";
import { besideName } from "../../lib/format";
import { canGroupAsFollowup, showsRunSummary } from "../../lib/model/messages";
import { EMPTY, useStore } from "../../lib/store";
import { useForms } from "../../lib/useForms";
import { foldedAskId, resolveDisplayedHitId, saysOnlyOption, useChatFind } from "./chatFind";
import { linkDecisionAnswers } from "./decisionLinks";
import type { Receipt } from "./MessageRow";
import { messageOf, partFrom } from "./part";
import { buildRows, foldsAway, type Row } from "./rows";

const EMPTY_IDS = new Set<number>();

/** What the conversation reads of a member: not its status or activity, which change every step it takes. */
type Seat = Pick<
  Member,
  "id" | "group_id" | "name" | "is_lead" | "title" | "figure" | "role" | "created_at" | "cursor"
>;

type JoinedSeat = Seat & { at: number };

/** Written once for each list of members: every change of the store asks for it, in every chat kept open. */
const seatsRead = new WeakMap<Member[], string>();

function seatsOf(members: Member[]) {
  let json = seatsRead.get(members);
  if (json === undefined) {
    json = JSON.stringify(
      members.map(({ id, group_id, name, is_lead, title, figure, role, created_at, cursor }): Seat => {
        return { id, group_id, name, is_lead, title, figure, role, created_at, cursor };
      }),
    );
    seatsRead.set(members, json);
  }
  return json;
}

/** Decisions answered with an option or in words, and the last message of each turn whose summary goes under it.
 *  A bare choice answer ("B: label") shows in place on its decision, not again as a bubble; one with files
 *  keeps its bubble for these, without the words. */
export function buildShownMessages(
  messages: Message[],
  byId: { get: (id: number) => Message | undefined },
  names: Set<string>,
) {
  const { choices, replies } = linkDecisionAnswers(messages, byId);
  const runs = new Map<number, number>();
  const folded = new Set<number>();
  const foldedToAsk = new Map<number, number>();
  for (const m of messages) {
    if (m.answer) {
      const askId = foldedAskId(m, byId);
      if (askId !== null) {
        folded.add(m.id);
        foldedToAsk.set(m.id, askId);
      }
    }
    if (m.run_id && showsRunSummary(m) && !foldsAway(m, names)) runs.set(m.run_id, m.id);
  }
  const shown = messages.some((m) => m.answer)
    ? messages.filter((m) => !folded.has(m.id)).map((m) => (saysOnlyOption(m, byId) ? { ...m, text: "" } : m))
    : messages;
  return { choices, replies, lastOfRun: new Set(runs.values()), shown, foldedToAsk };
}

/** Read receipt under a boss message: who it reached among members present when sent, and who has picked it up. */
function computeReceipt(
  m: Message,
  joined: JoinedSeat[],
  byId: { get: (id: number) => Message | undefined },
): Receipt | undefined {
  if (m.sender !== "boss" || m.kind !== "chat") return undefined;
  const sent = Date.parse(m.created_at);
  const present = joined.filter((x) => x.at <= sent);
  const ment = m.mentions;
  const replied = m.reply_to ? byId.get(m.reply_to)?.sender : undefined;
  const to = ment.includes("all") ? present : present.filter((x) => ment.includes(x.name) || x.name === replied);
  const reached = to.length ? to : present.filter((x) => x.is_lead);
  const list = (read: boolean) =>
    reached
      .filter((x) => x.cursor >= m.id === read)
      .map((x) => x.name)
      .join(",");
  return { read: list(true), unread: list(false) };
}

/** Look across the virtual list boundary, but never group relayed messages, decisions, or messages > 10m apart. */
export function isFollowupRow(r: Row, prev: Row | undefined): boolean {
  if (r.kind !== "message" || prev?.kind !== "message") return false;
  if (!canGroupAsFollowup(r.m) || !canGroupAsFollowup(prev.m)) return false;
  if (r.m.sender !== prev.m.sender || prev.m.meta?.from || r.m.meta?.from) return false;
  return Math.abs(Date.parse(r.m.created_at) - Date.parse(prev.m.created_at)) <= 10 * 60 * 1000;
}

export function useChatViewData(groupId: number, from: number) {
  const taken = useStore((s) => s.messages[groupId] ?? EMPTY);
  const sending = useStore((s) => s.sending[groupId] ?? EMPTY);
  const part = useMemo(() => partFrom(taken, from), [taken, from]);
  const messages = useMemo(() => (sending.length ? [...part, ...sending] : part), [part, sending]);
  const loaded = useStore((s) => s.loaded[groupId] === true);
  const begins = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.draft);
  const closed = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.closed_at);
  // the members as the rows need them (a string, so a member's step does not render the conversation)
  const seatsJson = useStore((s) => seatsOf(s.members[groupId] ?? EMPTY));
  const members = useMemo(() => JSON.parse(seatsJson) as Seat[], [seatsJson]);
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  // what stands beside each name, rebuilt only when that changes (not on every status change)
  const roleKey = JSON.stringify(members.map((m) => [m.name, besideName(m)]));
  const roles = useMemo(() => Object.fromEntries(JSON.parse(roleKey) as [string, string][]), [roleKey]);
  const asks = useStore((s) => s.asks[groupId] ?? EMPTY);
  const waiting = useMemo(() => new Set(asks.map((m) => m.id)), [asks]);
  // a quoted message or a decision may be further back than the part
  const byId = useMemo(() => ({ get: (id: number) => messageOf(taken, id) }), [taken]);
  const { choices, replies, lastOfRun, shown, foldedToAsk } = useMemo(
    () => buildShownMessages(messages, byId, names),
    [messages, byId, names],
  );
  // the boss's latest message: the ones before it keep their receipt line without the readers
  const lastOwn = useMemo(() => {
    for (let i = shown.length - 1; i >= 0; i--)
      if (shown[i].sender === "boss" && shown[i].kind !== "system") return shown[i].id;
    return 0;
  }, [shown]);
  const joined = useMemo(() => members.map((x) => ({ ...x, at: Date.parse(x.created_at) })), [members]);
  const receiptOf = (m: Message) => computeReceipt(m, joined, byId);
  // Only new arrivals animate. A conversation opened from the rail is visible immediately.
  const [baseline, setBaseline] = useState<number | null>(null);
  if (baseline === null && loaded) setBaseline(taken[taken.length - 1]?.id ?? 0);
  const ready = baseline !== null;
  const rows = useMemo(() => buildRows(shown, names), [shown, names]);

  const find = useChatFind();
  const findHere = find.groupId === groupId;
  const rawCurrentId = findHere ? (find.hits[find.index]?.id ?? null) : null;
  const findCurrentId = rawCurrentId !== null ? resolveDisplayedHitId(rawCurrentId, foldedToAsk) : null;
  const findTerm = findHere ? find.query.trim().toLowerCase() : "";
  const findHitIds = useMemo(
    () =>
      findHere && find.hits.length
        ? new Set(find.hits.map((m) => resolveDisplayedHitId(m.id, foldedToAsk)))
        : EMPTY_IDS,
    [findHere, find.hits, foldedToAsk],
  );

  return {
    taken,
    sending,
    part,
    messages,
    loaded,
    begins,
    closed,
    forms,
    names,
    roles,
    waiting,
    byId,
    choices,
    replies,
    lastOfRun,
    shown,
    lastOwn,
    receiptOf,
    baseline,
    ready,
    rows,
    findHere,
    findCurrentId,
    findTerm,
    findHitIds,
  };
}
