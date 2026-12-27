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

/** Turns @name and #N / #card-N into links the renderer draws as tokens (outside code). Every #N
 *  becomes a link: its chip looks the card up when it draws (TaskRef), so the text does not depend on
 *  the board and a card's change redraws its chips only. */
const OPENING = /[(（“‘「『《"']$/;

export function tokenize(text: string, names: Set<string>) {
  const lowerNames = new Set([...names].map((n) => n.toLowerCase()));
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2
        ? part
        : keepPathBackslashes(part)
            .replace(/(^|[^\w/])@([a-zA-Z][\w-]*)/g, (m, p, n: string) => {
              const low = n.toLowerCase();
              return lowerNames.has(low) || low === "boss" || low === "all" ? `${p}[@${n}](mention:${low})` : m;
            })
            // (not inside a link's own text: `[#12](url)`, `[PR #12](url)` stay links)
            // an opening bracket or quote is glued to the chip (word joiner), so it never stays alone
            // at the end of a line while the chip wraps to the next
            .replace(
              /(^|[^\w&/#[])(#(?:card-)?(\d+))\b(?!\]\()/g,
              (_, p: string, ref, id) => `${p}${OPENING.test(p) ? "\u2060" : ""}[${ref}](card:${id})`,
            ),
    )
    .join("");
}
