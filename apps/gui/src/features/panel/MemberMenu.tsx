// Right-click or Shift+F10 on somebody in the new look's panel: mention, page, log and stop.
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { errorText } from "../../lib/api";
import { focusComposer } from "../../lib/focus";
import { shownName } from "../../lib/format";
import { actions, type Teammate, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";

/** Puts @name at the end of the draft and goes there. */
function mention(chat: number, name: string) {
  actions.draft(chat, (d) => ({ text: `${d.text}${d.text && !/\s$/.test(d.text) ? " " : ""}@${name} ` }));
  actions.setView("chat");
  requestAnimationFrame(focusComposer);
}

/** `chat`: the one that is open; `m`: the member as it is in the thread the row is about. */
export function MemberMenu({ chat, m, children }: { chat: number; m: Teammate; children: ReactNode }) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const api = useStore((s) => s.api)!;
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const items = (): Action[] => [
    {
      id: "mention",
      label: t("live.mention", { name: shownName(m.name) }),
      icon: "at",
      onSelect: () => mention(chat, m.name),
    },
    { id: "profile", label: t("live.profile"), icon: "person", onSelect: () => actions.setView("member", m.name) },
    // (its log is the open chat's)
    ...(m.group_id === chat
      ? [{ id: "log", label: t("live.log"), icon: "run", onSelect: () => actions.showMemberLog(m.name) } as const]
      : []),
    ...(m.status === "working"
      ? [
          {
            id: "stop",
            label: t("live.stop"),
            icon: "stop",
            separatorBefore: true,
            destructive: true,
            onSelect: () =>
              void api.memberAction(m.group_id, m.name, "stop").catch((e: unknown) => actions.fail(errorText(e))),
          } as const,
        ]
      : []),
  ];
  return (
    <div
      ref={row}
      onContextMenu={(e) => {
        e.preventDefault();
        setPos({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (pos || !isContextMenuKey(e)) return;
        e.preventDefault();
        setPos(anchorFromElement(row.current!));
      }}
    >
      {children}
      {pos && (
        <ContextMenu
          label={t("live.actions")}
          items={items()}
          pos={pos}
          onClose={(refocus) => {
            setPos(null);
            if (refocus) row.current?.querySelector("button")?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}
