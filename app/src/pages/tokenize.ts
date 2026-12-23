// Message Markdown preprocessing lifted from apps/gui/src/features/chat/tokenize.ts:
// lists end where forum text means them to, Windows paths keep their backslashes,
// @name / @boss mentions become mention: links, and #12 post references become post: links.
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const MENTION_RE = /(^|[^\w/])@([a-z][\w-]*)/g;
const POST_REF_RE = /(!?\[[^\]]*\]\([^)]*\))|(^|[^\w/#])#([1-9]\d*)(?!\w)/g;

/**
 * A line right after a list item that is not itself an item (and not indented) starts a new
 * paragraph: in a comment it is the next thought, not more of the last item.
 */
export function separateLists(text: string): string {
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
function keepPathBackslashes(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const prev = text[i - 1];
    const inWord = prev !== undefined && !/\s/.test(prev);
    out += (inWord && text[i + 1] !== "\n") || text[i + 1] === "\\" ? "\\\\" : c;
  }
  return out;
}

/** Turns @name / @boss into `mention:` links and `#12` into `post:` links outside code spans and fences. */
export function tokenize(text: string, names: ReadonlySet<string>): string {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) => {
      if (i % 2) return part;
      const escaped = keepPathBackslashes(part);
      const withPosts = escaped.replace(
        POST_REF_RE,
        (_match, existingLink: string | undefined, prefix: string | undefined, n: string | undefined) =>
          existingLink !== undefined ? existingLink : `${prefix ?? ""}[#${n}](post:${n})`,
      );
      return withPosts.replace(MENTION_RE, (m, p: string, n: string) =>
        names.has(n) || n === "boss" ? `${p}[@${n}](mention:${n})` : m,
      );
    })
    .join("");
}
