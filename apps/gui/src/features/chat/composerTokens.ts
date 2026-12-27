// Draft token rules shared across the composer: mirror highlighting, completion triggers,
// wake-target mentions, and whole-mention backspace deletion.
import { codeParts } from "./tokenize";

const esc = (t: string) => t.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!);

/** Renders HTML for the composer mirror layer, highlighting valid `@mentions` and `#card` references outside code. */
export function renderDraftMirror(
  text: string,
  canonicalName: (raw: string) => string | undefined,
  cardIds: ReadonlySet<number>,
) {
  return (
    codeParts(text)
      .map(({ text: part, code }) => {
        if (code) return esc(part);
        const tokenRe = /(^|[^\w/])@([a-zA-Z][\w-]*)|(^|[^\w&/#])#(?:card-)?(\d+)\b/g;
        let out = "",
          last = 0,
          m: RegExpExecArray | null;
        while ((m = tokenRe.exec(part))) {
          out += esc(part.slice(last, m.index));
          if (m[2] !== undefined) {
            const pre = m[1],
              name = m[2];
            out += esc(pre) + (canonicalName(name) ? `<span class="tok-at">@${esc(name)}</span>` : `@${esc(name)}`);
          } else {
            const pre = m[3],
              id = m[4],
              raw = m[0].slice(pre.length);
            out += esc(pre) + (cardIds.has(+id) ? `<span class="tok-task">${esc(raw)}</span>` : esc(raw));
          }
          last = m.index + m[0].length;
        }
        return out + esc(part.slice(last));
      })
      .join("") + (text.endsWith("\n") ? " " : "")
  );
}

/** Finds an active `@mention` or `#card` completion token ending at `caret`, or null. */
export function tokenBeforeCaret(value: string, caret: number) {
  const head = value.slice(0, caret);
  const at = /(^|[^\w/])@([\p{L}\p{N}_-]*)$/u.exec(head);
  if (at) return { kind: "@" as const, q: at[2].toLowerCase(), start: caret - at[2].length };
  const hash = /(^|[^\w&/#])#([^\s@#]*)$/.exec(head);
  return hash ? { kind: "#" as const, q: hash[2].toLowerCase(), start: caret - hash[2].length } : null;
}

/** Who a draft wakes, as the daemon routes it: `@mentions` outside code plus the replied-to member. */
export function draftMentions(
  text: string,
  canonicalName: (raw: string) => string | undefined,
  replyCanonical?: string,
) {
  const mentioned = new Set(
    codeParts(text)
      .flatMap((p) => (p.code ? [] : [...p.text.matchAll(/(^|[^\w/])@([a-zA-Z][\w-]*)/g)]))
      .map((x) => canonicalName(x[2]))
      .filter((n): n is string => n !== undefined),
  );
  if (replyCanonical) mentioned.add(replyCanonical);
  return mentioned;
}

/** If the caret sits right after an inserted `@name` (with optional trailing space), returns the index to delete back to. */
export function mentionBackspaceStart(
  value: string,
  caret: number,
  canonicalName: (raw: string) => string | undefined,
) {
  const before = value.slice(0, caret);
  const m = /(^|[^\w/])@([a-zA-Z][\w-]*) ?$/.exec(before);
  if (!m || !canonicalName(m[2])) return null;
  return before.length - m[0].length + m[1].length;
}
