import { type ReactNode } from "react";

import { Avatar, type Face } from "./avatar.tsx";

export type IconName = "search" | "attach" | "back" | "plus" | "settings" | "panel" | "check" | "retry";

export function Button(p: {
  children: ReactNode;
  tone?: "primary" | "plain";
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" data-tone={p.tone ?? "plain"} disabled={p.disabled} onClick={p.onClick}>
      {p.children}
    </button>
  );
}

/** An icon alone; the label is its tooltip and its accessible name. */
export function Tool(p: { icon: IconName; label: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" aria-label={p.label} data-icon={p.icon} disabled={p.disabled} onClick={p.onClick} />;
}

/**
 * Where the boss writes: `start` opens a post, `reply` answers a comment, `end` adds to the post.
 * Enter sends, Shift+Enter is a new line, and Enter that ends an IME composition does neither.
 */
export function Writer(p: {
  kind: "start" | "reply" | "end";
  value: string;
  placeholder: string;
  sendLabel: string;
  face?: Face;
  autoFocus?: boolean;
  onChange: (value: string) => void;
  onSend: () => void;
  onEscape?: () => void;
}) {
  return (
    <div data-writer={p.kind}>
      {p.face && <Avatar face={p.face} size={28} />}
      <textarea
        rows={1}
        value={p.value}
        placeholder={p.placeholder}
        aria-label={p.placeholder}
        autoFocus={p.autoFocus}
        onChange={(e) => p.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") p.onEscape?.();
          if (e.key !== "Enter" || e.shiftKey) return;
          e.preventDefault();
          if (p.value.trim()) p.onSend();
        }}
      />
      <Button tone="primary" disabled={!p.value.trim()} onClick={p.onSend}>
        {p.sendLabel}
      </Button>
    </div>
  );
}
