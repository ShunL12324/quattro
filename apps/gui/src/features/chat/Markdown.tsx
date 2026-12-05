// Message markdown with @mentions and #card references turned into chips.
import { useMemo } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { Icon } from "../../design";
import { type Card, inTauri } from "../../lib/api";
import { actions } from "../../lib/store";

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

/** Turns @name and #N / #card-N into links the renderer draws as tokens (outside code). */
function tokenize(text: string, names: Set<string>, cards: Set<number>) {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/(^|[^\w/])@([a-z][\w-]*)/g, (m, p, n) =>
              names.has(n) || n === "boss" || n === "all" ? `${p}[@${n}](mention:${n})` : m,
            )
            .replace(/(^|[^\w&/#])#(?:card-)?(\d+)\b/g, (m, p, id) =>
              cards.has(+id) ? `${p}[#${id}](card:${id})` : m,
            ),
    )
    .join("");
}

export function MarkdownBody({ text, names, cards }: { text: string; names: Set<string>; cards: Card[] }) {
  const ids = useMemo(() => new Set(cards.map((c) => c.id)), [cards]);
  const md = useMemo(() => tokenize(separateLists(text), names, ids), [text, names, ids]);
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkBreaks]}
      urlTransform={(url) => (/^(mention:[a-z][\w-]*|card:\d+)$/.test(url) ? url : defaultUrlTransform(url))}
      components={{
        a: ({ href = "", children }) => {
          if (href.startsWith("mention:")) {
            const n = href.slice(8);
            return <span className={`mention ${n === "boss" ? "mention--boss" : ""}`}>{children}</span>;
          }
          if (href.startsWith("card:")) {
            const c = cards.find((x) => x.id === +href.slice(5));
            return c ? (
              <button
                type="button"
                className="taskref"
                title={`查看任务 #${c.id} ${c.title}`}
                onClick={() => actions.openCard(c.id)}
              >
                <Icon
                  name={c.status === "done" ? "stage-done" : c.status === "doing" ? "stage-active" : "stage-queued"}
                  size={12}
                />
                <span className="taskref-txt">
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
        table: ({ children }) => (
          <div className="md-table">
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {md}
    </Markdown>
  );
}
