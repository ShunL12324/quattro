// Markdown renderer lifted from apps/gui/src/features/chat/Markdown.tsx for Quattro Next.
// Wraps rendered HTML in `@quattro/kit`'s <Prose> and renders @name / @boss via <Mention>.
// Uses zero className or style props so all looks live strictly in kit/.
import { Mention, Prose } from "@quattro/kit";
import { autolinksExtension } from "@tanstack/markdown/extensions/autolinks";
import { renderMarkdownReact } from "@tanstack/markdown/react";
import { memo, type ReactNode } from "react";

import { separateLists, tokenize } from "./tokenize.ts";

// Bounded LRU cache of rendered Markdown trees so 600-comment posts and re-opens stay fast.
const rendered = new Map<string, ReactNode>();
const RENDERED_MAX = 800;
const memberKeys = new WeakMap<ReadonlySet<string>, string>();

function memberKeyOf(members: ReadonlySet<string>): string {
  let sig = memberKeys.get(members);
  if (sig === undefined) {
    sig = [...members].sort().join(",");
    memberKeys.set(members, sig);
  }
  return sig;
}

const urlTransform = (url: string, _kind: "link" | "image", defaultUrl: string) =>
  /^mention:[a-z][\w-]*$/.test(url) ? url : defaultUrl;
const extensions = [autolinksExtension()];

// Single-paragraph text containing only plain text, `@mentions`, and single-backtick inline code
// renders identically without invoking the full remark/unified AST pipeline (keeps 600-comment
// posts well under 300 ms on a 4x slower CPU).
const NEEDS_FULL_MD = /[\n*_[\]<>#~|\\]|https?:\/\/|mailto:|``|^\s*[-+]\s|^\s*\d+[.)]\s/i;
const MENTION_RE = /(^|[^\w/])@([a-z][\w-]*)/g;

function renderInlineText(
  text: string,
  members: ReadonlySet<string>,
  youLabel: string,
  keyPrefix: string,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let seq = 0;
  MENTION_RE.lastIndex = 0;
  for (let m = MENTION_RE.exec(text); m; m = MENTION_RE.exec(text)) {
    const [full, prefix, name] = m;
    if (!members.has(name) && name !== "boss") continue;
    const mentionStart = m.index + prefix.length;
    if (mentionStart > last) nodes.push(text.slice(last, mentionStart));
    nodes.push(
      name === "boss" ? (
        <Mention key={`${keyPrefix}m${seq++}`} name={youLabel} you />
      ) : (
        <Mention key={`${keyPrefix}m${seq++}`} name={name} />
      ),
    );
    last = m.index + full.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function tryFastParagraph(body: string, members: ReadonlySet<string>, youLabel: string): ReactNode | null {
  const trimmed = body.trim();
  if (!trimmed || NEEDS_FULL_MD.test(trimmed)) return null;
  const parts = trimmed.split(/(`[^`]+`)/g);
  // Odd unclosed backtick: let full Markdown parser decide.
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i].includes("`")) return null;
  }
  const children: ReactNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      children.push(<code key={`c${i}`}>{part.slice(1, -1)}</code>);
    } else {
      children.push(...renderInlineText(part, members, youLabel, `t${i}`));
    }
  }
  return <p>{children}</p>;
}

function renderBody(body: string, members: ReadonlySet<string>, youLabel: string): ReactNode {
  const fast = tryFastParagraph(body, members, youLabel);
  if (fast !== null) return fast;
  const md = tokenize(separateLists(body), members);
  return renderMarkdownReact(md, {
    frontmatter: false,
    urlTransform,
    extensions,
    components: {
      a: ({ href = "", children }: { href?: string; children?: ReactNode }) => {
        if (href.startsWith("mention:")) {
          const name = href.slice(8);
          if (name === "boss") return <Mention name={youLabel} you />;
          return <Mention name={name} />;
        }
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      },
    },
  });
}

export interface MarkdownProps {
  body: string;
  members: ReadonlySet<string>;
  youLabel: string;
}

export const Markdown = memo(function Markdown({ body, members, youLabel }: MarkdownProps) {
  const key = `${youLabel}\n${memberKeyOf(members)}\n${body}`;
  let out = rendered.get(key);
  if (out === undefined) {
    out = renderBody(body, members, youLabel);
    if (rendered.size >= RENDERED_MAX) {
      const oldest = rendered.keys().next().value;
      if (oldest !== undefined) rendered.delete(oldest);
    }
  } else {
    rendered.delete(key);
  }
  rendered.set(key, out);
  return <Prose>{out}</Prose>;
});
