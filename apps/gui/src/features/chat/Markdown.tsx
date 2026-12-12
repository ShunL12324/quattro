// Message markdown with @mentions and #card references turned into chips.
import { autolinksExtension } from "@tanstack/markdown/extensions/autolinks";
import { renderMarkdownReact } from "@tanstack/markdown/react";
import { Children, isValidElement, type ReactNode, useMemo } from "react";

import { Icon } from "../../design";
import i18n from "../../i18n";
import { type Card, inTauri } from "../../lib/api";
import { actions } from "../../lib/store";
import { InlineFile, InlineImage } from "./Inline";

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
/**
 * A line right after a list item that is not itself an item (and not indented) starts a new
 * paragraph: in chat it is the next thought, not more of the last item (Markdown would merge it).
 */
function separateLists(text: string) {
  const out: string[] = [];
  let fence = false;
  let prevItem = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    else if (!fence && prevItem && line.trim() && !LIST_ITEM.test(line) && !/^\s/.test(line)) out.push("");
    out.push(line);
    prevItem = !fence && LIST_ITEM.test(line);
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

/** Turns @name and #N / #card-N into links the renderer draws as tokens (outside code). */
function tokenize(text: string, names: Set<string>, cards: Set<number>) {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2
        ? part
        : keepPathBackslashes(part)
            .replace(/(^|[^\w/])@([a-z][\w-]*)/g, (m, p, n) =>
              names.has(n) || n === "boss" || n === "all" ? `${p}[@${n}](mention:${n})` : m,
            )
            .replace(/(^|[^\w&/#])#(?:card-)?(\d+)\b/g, (m, p, id) =>
              cards.has(+id) ? `${p}[#${id}](card:${id})` : m,
            ),
    )
    .join("");
}

// Rendered messages (TanStack Markdown), kept across mounts: reopening a group (or scrolling back) does not parse every
// message again. Keyed by the tokenized text and the cards it shows; bounded, oldest out first.
const rendered = new Map<string, ReactNode>();
const RENDERED_MAX = 800;

export function MarkdownBody({ text, names, cards }: { text: string; names: Set<string>; cards: Card[] }) {
  const ids = useMemo(() => new Set(cards.map((c) => c.id)), [cards]);
  const md = useMemo(() => tokenize(separateLists(text), names, ids), [text, names, ids]);
  // only the cards this text points at matter to its rendering
  const shown = cards
    .filter((c) => md.includes(`(card:${c.id})`))
    .map((c) => `${c.id}:${c.status}:${c.title}`)
    .join("|");
  // the language is part of the key: a rendered message carries translated titles (the task chips)
  const key = `${i18n.language}\n${shown}\n---\n${md}`;
  let out = rendered.get(key);
  if (out === undefined) {
    out = render(md, cards);
    if (rendered.size >= RENDERED_MAX) rendered.delete(rendered.keys().next().value!);
    rendered.set(key, out);
  }
  return out;
}

// the app's own link kinds pass the URL policy (attachment:<name> = a file the daemon kept for the
// message); everything else keeps the library's (unsafe protocols removed)
const urlTransform = (url: string, _kind: "link" | "image", defaultUrl: string) =>
  /^(mention:[a-z][\w-]*|card:\d+|attachment:[^/\\]+|lib:[^\\]+)$/.test(url) ? url : defaultUrl;
const extensions = [autolinksExtension()];

function render(md: string, cards: Card[]): ReactNode {
  return renderMarkdownReact(md, {
    // a message that opens with --- is text, not frontmatter
    frontmatter: false,
    urlTransform,
    extensions,
    components: {
      img: ({ src = "", alt = "" }: { src?: string; alt?: string }) =>
        src.startsWith("attachment:") ? (
          <InlineImage name={src.slice(11)} alt={alt} />
        ) : (
          <button
            type="button"
            className="sheet att-img"
            title={i18n.t("chat:file.open", { name: alt || src })}
            onClick={() => actions.viewImages([{ src, name: alt || src }])}
          >
            <span className="sheet-preview">
              <img src={src} alt={alt} loading="lazy" />
            </span>
          </button>
        ),
      a: ({ href = "", children }: { href?: string; children?: ReactNode }) => {
        if (href.startsWith("attachment:")) return <InlineFile name={href.slice(11)}>{children}</InlineFile>;
        // a document of the group's library: opens in the 资料 tab
        if (href.startsWith("lib:")) {
          const name = decodeURIComponent(href.slice(4));
          return (
            <button
              type="button"
              className="btn ref att-inline"
              title={i18n.t("chat:markdown.openLibrary", { name })}
              onClick={() => actions.openLibrary(name)}
            >
              <Icon name="library" size={14} />
              <span className="ref-txt">{children}</span>
            </button>
          );
        }
        if (href.startsWith("mention:")) {
          const n = href.slice(8);
          return <span className={`mention ${n === "boss" ? "mention--boss" : ""}`}>{children}</span>;
        }
        if (href.startsWith("card:")) {
          const c = cards.find((x) => x.id === +href.slice(5));
          return c ? (
            <button
              type="button"
              className="btn ref taskref"
              title={i18n.t("chat:markdown.openTask", { id: c.id, title: c.title })}
              onClick={() => actions.openCard(c.id)}
            >
              <Icon
                name={c.status === "done" ? "stage-done" : c.status === "doing" ? "stage-active" : "stage-queued"}
                size={14}
              />
              <span className="ref-txt">
                #{c.id} {c.title}
              </span>
            </button>
          ) : (
            <>{children}</>
          );
        }
        return (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (!inTauri || !/^(https?:|mailto:)/i.test(href)) return;
              e.preventDefault();
              void import("@tauri-apps/plugin-opener")
                .then((m) => m.openUrl(href))
                .catch((err) => actions.fail(String(err?.message ?? err)));
            }}
          >
            {children}
          </a>
        );
      },
      // a paragraph that is only bold text is a section title in a report (spaced as one)
      p: ({ children }: { children?: ReactNode }) => {
        const parts = Children.toArray(children).filter((c) => !(typeof c === "string" && !c.trim()));
        const title = parts.length === 1 && isValidElement(parts[0]) && parts[0].type === "strong";
        return <p className={title ? "md-title" : undefined}>{children}</p>;
      },
      table: ({ children }: { children?: ReactNode }) => (
        <div className="md-table">
          <table>{children}</table>
        </div>
      ),
    },
  });
}
