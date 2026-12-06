// System notices in the chat (messages from "system"). The daemon stores what happened as a code and
// its values (`meta`), with English text beside it for the agents; the app says it in its own
// language. Notices written before codes existed carry only their Chinese text: the known ones are
// recognised by pattern, anything else is shown as written.
import i18n from "../i18n";
import type { Message } from "./api";

export type Notice =
  | { code: "member_joined"; params: { by: string; member: string; engine: string; model?: string; role?: string } }
  | { code: "member_left"; params: { by: string; member: string } }
  | { code: "chain_paused"; params: { count: number } }
  | { code: "turn_failed"; params: { member: string; error: string } };

const CODES = ["member_joined", "member_left", "chain_paused", "turn_failed"] as const;

// the Chinese texts the daemon wrote before notices had codes
const LEGACY: [RegExp, (m: RegExpMatchArray) => Notice][] = [
  [
    /^(\S+) 把 (\S+)（([^）·]+?)(?: · ([^）]+))?）加入了群(?:：(.*))?$/s,
    (m) => ({ code: "member_joined", params: { by: m[1], member: m[2], engine: m[3], model: m[4], role: m[5] } }),
  ],
  [/^(\S+) 让 (\S+) 离开了群$/, (m) => ({ code: "member_left", params: { by: m[1], member: m[2] } })],
  [/连续互相叫醒 (\d+) 次/, (m) => ({ code: "chain_paused", params: { count: Number(m[1]) } })],
  [
    /^(\S+) 这一轮失败了：(.*?)(?:。发给它的消息还在.*)?$/s,
    (m) => ({ code: "turn_failed", params: { member: m[1], error: m[2] } }),
  ],
];

/** What a system message says happened, or null when it is not a known notice. */
export function noticeOf(m: Pick<Message, "text" | "meta">): Notice | null {
  const meta = m.meta;
  if (meta && (CODES as readonly string[]).includes(meta.code)) return meta as Notice;
  for (const [re, make] of LEGACY) {
    const hit = m.text.match(re);
    if (hit) return make(hit);
  }
  return null;
}

/** Who did it, as the reader sees it ("boss" is the reader). */
const who = (name: string) => (name === "boss" ? i18n.t("common:role.you") : name);

/** The notice in the app's language (a message without a known notice: its own text). */
export function noticeText(m: Pick<Message, "text" | "meta">): string {
  const n = noticeOf(m);
  if (!n) return m.text;
  switch (n.code) {
    case "member_joined": {
      const { by, member, engine, model, role } = n.params;
      const setup = model ? `${engine} · ${model}` : engine;
      return role
        ? i18n.t("notices:member_joined", { by: who(by), member, setup, role })
        : i18n.t("notices:member_joined", { by: who(by), member, setup, context: "plain" });
    }
    case "member_left":
      return i18n.t("notices:member_left", { by: who(n.params.by), member: n.params.member });
    case "chain_paused":
      return i18n.t("notices:chain_paused", { count: n.params.count });
    case "turn_failed":
      return i18n.t("notices:turn_failed", n.params);
  }
}
