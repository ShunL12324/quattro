// Message markdown with @mentions and #card references turned into chips.
import { autolinksExtension } from "@tanstack/markdown/extensions/autolinks";
import { renderMarkdownReact } from "@tanstack/markdown/react";
import { isValidElement, type ReactNode, useContext, useMemo } from "react";

import i18n from "../../i18n";
import { errorText, groupRef, inTauri, sibling } from "../../lib/api";
import { shortTitle } from "../../lib/format";
import { actions, ChatGroup, findCard, getState, useStore } from "../../lib/store";
import { mainOf, threadTitle } from "../../lib/threads";
import { tip } from "../../ui/tooltip";
import { InlineExternalImage, InlineFile, InlineImage } from "./Inline";
import { separateLists, tokenize } from "./tokenize";

// Rendered messages (TanStack Markdown), kept across mounts: reopening a group (or scrolling back) does not parse every
// message again. Keyed by the language and the text; bounded, the least recently used out first.
const rendered = new Map<string, ReactNode>();
const RENDERED_MAX = 800;

export function MarkdownBody({ text, names }: { text: string; names: Set<string> }) {
  const md = useMemo(() => tokenize(separateLists(text), names), [text, names]);
  // the language is part of the key: a rendered message carries translated words (file tips)
  const key = `${i18n.language}\n${md}`;
  let out = rendered.get(key);
  if (out === undefined) {
    out = render(md);
    if (rendered.size >= RENDERED_MAX) rendered.delete(rendered.keys().next().value!);
  } else rendered.delete(key);
  rendered.set(key, out);
  return out;
}

/** A #N in a message: the card's chip while the originating project has that card, the text as written otherwise. */
function TaskRef({ id, children }: { id: number; children?: ReactNode }) {
  const chat = useContext(ChatGroup);
  const c = useStore((s) => findCard(s, id, chat ?? s.active));
  if (!c) return <>{children}</>;
  const open = () => {
    const s = getState();
    if (
      s.active === null ||
      groupRef(s.active).host !== groupRef(c.group_id).host ||
      mainOf(s.groups, s.active) !== mainOf(s.groups, c.group_id)
    ) {
      void actions.open(c.group_id).then(() => {
        if (getState().active === c.group_id) actions.openCard(c.id);
      });
    } else {
      actions.openCard(c.id);
    }
  };
  // a small chip: the number always, the title cut to about 20 characters, the whole in the tip
  return (
    <button type="button" className="task-ref" onClick={open} {...tip(`#${c.id} ${c.title}`)}>
      <span>#{c.id}</span>
      {c.title.trim() && <span className="clip">{shortTitle(c.title)}</span>}
    </button>
  );
}

/** A "thread #N" in a message: opens that thread; the text as written where there is none. */
function ThreadRef({ id, children }: { id: number; children?: ReactNode }) {
  const chat = useContext(ChatGroup);
  const g = useStore((s) => {
    const here = chat ?? s.active;
    return here === null ? undefined : s.groups.find((x) => x.id === sibling(here, id) && x.project !== undefined);
  });
  if (!g) return <>{children}</>;
  const title = threadTitle(g);
  return (
    <button type="button" className="task-ref" onClick={() => void actions.open(g.id)} {...tip(`#${id} ${title}`)}>
      <span>#{id}</span>
      {title.trim() && <span className="clip">{shortTitle(title)}</span>}
    </button>
  );
}

// the app's own link kinds pass the URL policy (attachment:<name> = a file the daemon kept for the
// message); everything else keeps the library's (unsafe protocols removed)
const urlTransform = (url: string, _kind: "link" | "image", defaultUrl: string) =>
  /^(mention:[a-z][\w-]*|card:\d+|thread:\d+|attachment:[^/\\]+|lib:[^\\]+)$/.test(url) ? url : defaultUrl;
const extensions = [autolinksExtension()];

function decodeLibraryName(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

// The blocks of a text carry a class, so the space after them is styled by it (chat.css .md-block).
const BLOCKS = ["ul", "ol", "pre", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"] as const;
const blocks = Object.fromEntries(
  BLOCKS.map((Tag) => [
    Tag,
    ({ className, ...props }: { className?: string }) => (
      <Tag className={className ? `md-block ${className}` : "md-block"} {...props} />
    ),
  ]),
);

function render(md: string): ReactNode {
  return renderMarkdownReact(md, {
    // a message that opens with --- is text, not frontmatter
    frontmatter: false,
    urlTransform,
    extensions,
    components: {
      ...blocks,
      img: ({ src = "", alt = "" }: { src?: string; alt?: string }) =>
        src.startsWith("attachment:") ? (
          <InlineImage name={src.slice(11)} alt={alt} />
        ) : (
          <InlineExternalImage src={src} alt={alt} />
        ),
      a: ({ href = "", children }: { href?: string; children?: ReactNode }) => {
        if (href.startsWith("attachment:")) return <InlineFile name={href.slice(11)}>{children}</InlineFile>;
        // a document of the group's library: opens in the 资料 tab
        if (href.startsWith("lib:")) {
          const name = decodeLibraryName(href.slice(4));
          return (
            <button
              type="button"
              className="btn ref att-inline"
              {...tip(i18n.t("chat:markdown.openLibrary", { name }))}
              onClick={() => actions.openLibrary(name)}
            >
              {children}
            </button>
          );
        }
        if (href.startsWith("mention:")) {
          const n = href.slice(8);
          return <span className={`mention ${n === "boss" ? "mention--boss" : ""}`}>{children}</span>;
        }
        if (href.startsWith("card:")) return <TaskRef id={+href.slice(5)}>{children}</TaskRef>;
        if (href.startsWith("thread:")) return <ThreadRef id={+href.slice(7)}>{children}</ThreadRef>;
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
                .catch((err) => actions.fail(errorText(err)));
            }}
          >
            {children}
          </a>
        );
      },
      // a paragraph that is only bold text is a section title in a report (spaced as one)
      p: ({ children }: { children?: ReactNode }) => {
        const parts: ReactNode[] = [];
        const walk = (node: ReactNode) => {
          if (Array.isArray(node)) node.forEach(walk);
          else if (node != null && typeof node !== "boolean" && !(typeof node === "string" && !node.trim()))
            parts.push(node);
        };
        walk(children);
        const title = parts.length === 1 && isValidElement(parts[0]) && parts[0].type === "strong";
        return <p className={title ? "md-block md-title" : "md-block"}>{children}</p>;
      },
      table: ({ children }: { children?: ReactNode }) => (
        <div className="md-block md-table">
          <table>{children}</table>
        </div>
      ),
    },
  });
}
