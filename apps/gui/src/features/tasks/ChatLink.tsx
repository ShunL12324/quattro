// From a task to what the chat says of it: its question or its failure. The answer and the retry are there.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { goTo } from "../../lib/focus";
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
      <Icon name="chevron-right" size={14} />
    </button>
  );
}

/** To the question in its chat; where no message of it is known, to the chat it was asked in. */
export function QuestionLink({ thread, ask, hint }: { thread: number; ask?: number | null; hint?: string }) {
  const { t } = useTranslation("tasks");
  return (
    <ChatLink tone="warn" hint={hint || undefined} onClick={() => void goTo(thread, ask ?? null)}>
      {t("questionInChat")}
    </ChatLink>
  );
}
