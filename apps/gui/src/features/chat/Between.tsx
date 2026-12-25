// One message between members: smaller than what is said to the boss, with who it is for.
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import type { Message } from "../../lib/api";
import { fullTime, hhmm, shownName } from "../../lib/format";
import { tip } from "../../ui/tooltip";

export function Between({
  m,
  to,
  groupId,
  form,
  children,
}: {
  m: Message;
  /** Who it is for. */
  to: string[];
  groupId: number;
  form?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation(["chat", "common"]);
  return (
    <>
      <Avatar form={form} seed={`${groupId}:${m.sender}`} size="sm" />
      <div>
        <div className="rp-title">
          <b>{shownName(m.sender)}</b>
          {to.length > 0 && <i>{t("talk.to", { names: to.map(shownName).join(t("common:listSeparator")) })}</i>}
          <time {...tip(fullTime(m.created_at))}>{hhmm(m.created_at)}</time>
        </div>
        {children}
      </div>
    </>
  );
}
