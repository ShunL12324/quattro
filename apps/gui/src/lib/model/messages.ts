// Shared per-kind rules for chat messages ("chat" | "ask" | "system" | "aside").
// Keeping every kind's semantics in one exhaustive table means a new Message["kind"] fails to compile
// until chat, search, media, unread, and notification decisions are all made deliberately.
import type { Message } from "../api";

export type MessageKind = Message["kind"];

interface MessageKindRules {
  /** Included in in-chat find and command-palette message search. */
  readonly searchable: boolean;
  /** Scanned for inline images/videos and media attachments. */
  readonly collectsMedia: boolean;
  /** Counted in unread totals when sent by someone other than the boss (system notices count; asides do not). */
  readonly countsUnread: boolean;
  /** Eligible for desktop notifications and scrolled-away unread hints when sent by someone other than the boss. */
  readonly alertsBoss: boolean;
  /** Treated as calling for the boss's attention even without an explicit @boss mention. */
  readonly callsBoss: boolean;
  /** Eligible to display a turn's run summary when not folded into inter-member talk. */
  readonly showsRunSummary: boolean;
  /** Allowed to visually group with an adjacent same-sender message as a follow-up. */
  readonly groupsAsFollowup: boolean;
  /** Advances a conversation's last-activity timestamp (`last_at`). */
  readonly updatesLastAt: boolean;
  /** Updates the conversation's rail preview snippet (`last_line`) when arriving as a message event. */
  readonly updatesLastLine: boolean;
  /** Eligible to fold into an inter-member talk stretch (`betweenMembers`). */
  readonly canFoldBetweenMembers: boolean;
}

const RULES: Record<MessageKind, MessageKindRules> = {
  chat: {
    searchable: true,
    collectsMedia: true,
    countsUnread: true,
    alertsBoss: true,
    callsBoss: false,
    showsRunSummary: true,
    groupsAsFollowup: true,
    updatesLastAt: true,
    updatesLastLine: true,
    canFoldBetweenMembers: true,
  },
  ask: {
    searchable: true,
    collectsMedia: true,
    countsUnread: true,
    alertsBoss: true,
    callsBoss: true,
    showsRunSummary: true,
    groupsAsFollowup: false,
    updatesLastAt: true,
    updatesLastLine: true,
    canFoldBetweenMembers: false,
  },
  system: {
    searchable: false,
    collectsMedia: false,
    countsUnread: true,
    alertsBoss: false,
    callsBoss: false,
    showsRunSummary: false,
    groupsAsFollowup: false,
    updatesLastAt: true,
    updatesLastLine: false,
    canFoldBetweenMembers: false,
  },
  aside: {
    searchable: false,
    collectsMedia: false,
    countsUnread: false,
    alertsBoss: false,
    callsBoss: false,
    showsRunSummary: false,
    groupsAsFollowup: false,
    updatesLastAt: false,
    updatesLastLine: true,
    canFoldBetweenMembers: false,
  },
};

// Older clients seeing a future kind treat it like plain visible text without folding it as inter-member chatter.
const UNKNOWN_RULES: MessageKindRules = {
  ...RULES.chat,
  canFoldBetweenMembers: false,
};

const rulesOf = (kind: MessageKind): MessageKindRules =>
  Object.prototype.hasOwnProperty.call(RULES, kind) ? RULES[kind] : UNKNOWN_RULES;

export const isSearchableMessage = (m: Pick<Message, "kind">): boolean => rulesOf(m.kind).searchable;

export const collectsChatMedia = (m: Pick<Message, "kind">): boolean => rulesOf(m.kind).collectsMedia;

export const countsAsUnread = (m: Pick<Message, "kind" | "sender">): boolean =>
  m.sender !== "boss" && rulesOf(m.kind).countsUnread;

export const alertsBoss = (m: Pick<Message, "kind" | "sender">): boolean =>
  m.sender !== "boss" && rulesOf(m.kind).alertsBoss;

export const callsBoss = (m: { kind: MessageKind; mentions: readonly string[] }): boolean =>
  rulesOf(m.kind).callsBoss || m.mentions.includes("boss");

export const showsRunSummary = (m: Pick<Message, "kind" | "sender">): boolean =>
  m.sender !== "boss" && rulesOf(m.kind).showsRunSummary;

export const canGroupAsFollowup = (m: Pick<Message, "kind">): boolean => rulesOf(m.kind).groupsAsFollowup;

export const updatesLastAt = (m: Pick<Message, "kind">): boolean => rulesOf(m.kind).updatesLastAt;

export const updatesLastLine = (m: Pick<Message, "kind">): boolean => rulesOf(m.kind).updatesLastLine;

export const canFoldBetweenMembers = (m: Pick<Message, "kind">): boolean => rulesOf(m.kind).canFoldBetweenMembers;
