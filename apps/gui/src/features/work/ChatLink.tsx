// From a task to what the chat says of it: its question or its failure. The answer and the retry are there.
import type { ReactNode } from "react";

import { Icon } from "../../design";
import { tip } from "../../ui/tooltip";

export function ChatLink({
  tone,
  wraps,
  hint,
  onClick,
  children,
}: {
  tone: "warn" | "bad" | "";
  /** The words take the lines they need; else they are cut. */
  wraps?: boolean;
  hint?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className={`chat-link ${tone}`} onClick={onClick} {...tip(hint)}>
      <span className={wraps ? undefined : "clip"}>{children}</span>
      <Icon name="chevron-right" size="inline" />
    </button>
  );
}
