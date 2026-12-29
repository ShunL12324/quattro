// A message's text made ready for Markdown: lists end where chat means them to, Windows paths keep
// their backslashes, @mentions and #card references become links the renderer draws as chips.
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
/**
 * A line right after a list item that is not itself an item (and not indented) starts a new
 * paragraph: in chat it is the next thought, not more of the last item (Markdown would merge it).
 */
export function separateLists(text: string) {
  const out: string[] = [];
  let fence = false;
  let inList = false;
  for (const line of text.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      if (fence && !/^\s/.test(line)) inList = false;
    } else if (!fence && inList && line.trim() && !LIST_ITEM.test(line) && !/^\s/.test(line)) {
      out.push("");
      inList = false;
    }
    out.push(line);
    if (!fence) {
      if (LIST_ITEM.test(line)) inList = true;
      else if (!line.trim() || !/^\s/.test(line)) inList = false;
    }
  }
  return out.join("\n");
}

/**
 * Keeps the backslashes of Windows paths: in Markdown `\.` is an escaped dot, so
 * `C:\Users\Shun\.claude` would read `C:\Users\Shun.claude`. A backslash inside a word (after
 * anything but a space) is a path separator, as is a run of them at a word's start (`\\server`);
 * those are escaped. One at a word's start stays an escape (`\*not italic*`), one at a line's end a
 * line break.
 */
function keepPathBackslashes(text: string) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const prev = text[i - 1];
    const inWord = prev !== undefined && !/\s/.test(prev);
    // (one before a line end is a hard line break)
    out += (inWord && text[i + 1] !== "\n") || text[i + 1] === "\\" ? "\\\\" : c;
  }
  return out;
}

const OPENING = /[(（“‘「『《"']$/;

// A fenced block (to its closing line, or the end) or inline code between equal runs of backticks
// (within a paragraph); a run that opens nothing matches alone, without group 1 or 3.
const CODE =
  /^((?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*(`{3,}(?=[^`\n]*$)|~{3,}).*(?:\n(?![ \t>]*\2[`~]*[ \t]*$).*)*(?:\n.*)?)|((`+)(?!`)(?:[^`\n]|\n(?![ \t]*\n)|(?!\4(?!`))`+(?!`))*\4(?!`))|`+/gm;

/** A text cut at its code: a mention or reference inside code is none, as in the daemon
 *  (parse_mentions, model.rs). */
export function codeParts(text: string): { text: string; code: boolean }[] {
  const parts: { text: string; code: boolean }[] = [];
  let end = 0;
  for (const m of text.matchAll(CODE)) {
    if (m[1] === undefined && m[3] === undefined) continue;
    parts.push({ text: text.slice(end, m.index), code: false }, { text: m[0], code: true });
    end = m.index + m[0].length;
  }
  parts.push({ text: text.slice(end), code: false });
  return parts;
}

// "thread #2", "thread **#2**"; in the plural also those after it: "threads #2, #3 and #4"
const THREADS =
  /\bthread(?:[ \t\u00a0*_]+#\d+|s[ \t\u00a0*_]+#\d+(?:[*_]*(?:,? (?:and|or) |, ?| ?[&\u3001\u548c] ?)[*_]*#\d+)*)\b/gi;

/** Where in a text a `#` stands before the number of a thread, not of a task. */
export function threadRefs(text: string): ReadonlySet<number> {
  return new Set(
    [...text.matchAll(THREADS)].flatMap((said) => [...said[0].matchAll(/#/g)].map((ref) => said.index + ref.index)),
  );
}

/** Turns @name and #N / #card-N into links the renderer draws as tokens (outside code). Every #N
 *  becomes a link: its chip looks the card up when it draws (TaskRef), or the thread where the text says
 *  so (ThreadRef), so the text does not depend on the board and a card's change redraws its chips only. */
export function tokenize(text: string, names: Set<string>) {
  const lowerNames = new Set([...names].map((n) => n.toLowerCase()));
  return codeParts(text)
    .map(({ text: part, code }) => {
      if (code) return part;
      const said = keepPathBackslashes(part).replace(/(^|[^\w/])@([a-zA-Z][\w-]*)/g, (m, p, n: string) => {
        const low = n.toLowerCase();
        return lowerNames.has(low) || low === "boss" || low === "all" ? `${p}[@${n}](mention:${low})` : m;
      });
      const threads = threadRefs(said);
      // (not inside a link's own text: `[#12](url)`, `[PR #12](url)` stay links)
      // an opening bracket or quote is glued to the chip (word joiner), so it never stays alone
      // at the end of a line while the chip wraps to the next
      return said.replace(
        /(^|[^\w&/#[])(#(?:card-)?(\d+))\b(?!\]\()/g,
        (_, p: string, ref: string, id: string, at: number) =>
          `${p}${OPENING.test(p) ? "\u2060" : ""}[${ref}](${threads.has(at + p.length) ? "thread" : "card"}:${id})`,
      );
    })
    .join("");
}
