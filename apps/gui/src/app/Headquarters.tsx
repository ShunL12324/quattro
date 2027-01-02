// The column beside the conversation (#card-1203): Headquarters on top, apart from the threads under it.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { prepares } from "../lib/prepare";
import { projectLine } from "../lib/projectLine";
import { actions, useStore } from "../lib/store";
import { threadTitle } from "../lib/threads";
import { ContextMenu } from "../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../ui/contextMenu";
import { tip } from "../ui/tooltip";
import { folderActions } from "./folderActions";
import { stepThreadRow, THREAD_STEP_KEYS } from "./threadFocus";

/** The project's own chat, above its threads and not one of them. It says who is at work in the whole project, or
 *  what it asks the boss. */
export function HeadquartersCard({ project, onPick }: { project: number; onPick?: () => void }) {
  const { t } = useTranslation(["app", "common"]);
  const g = useStore((s) => s.groups.find((x) => x.id === project));
  const here = useStore((s) => s.active === project);
  const unread = useStore((s) => (here ? 0 : (s.unread[project] ?? 0)));
  const draft = useStore((s) => (here ? "" : (s.drafts[project]?.text ?? "").trim()));
  const line = useStore((s) => projectLine(s, project, t, draft));
  const [menu, setMenu] = useState<{ pos: { x: number; y: number }; row: HTMLElement } | null>(null);
  if (!g) return null;
  const items = folderActions(g, t);
  return (
    <div className="hq">
      <button
        type="button"
        data-group={project}
        className={`hq-card${here ? " selected" : ""}${unread ? " unread" : ""}${menu ? " menu-open" : ""}`}
        aria-current={here ? "page" : undefined}
        {...prepares(() => project)}
        onClick={() => {
          onPick?.();
          void actions.open(project);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ pos: { x: e.clientX, y: e.clientY }, row: e.currentTarget });
        }}
        onKeyDown={(e) => {
          if (e.key in THREAD_STEP_KEYS) {
            e.preventDefault();
            stepThreadRow(e.currentTarget, THREAD_STEP_KEYS[e.key]);
            return;
          }
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          setMenu({ pos: anchorFromElement(e.currentTarget), row: e.currentTarget });
        }}
      >
        <Icon name="grid" size="control" />
        <span className="hq-text">
          <b>{threadTitle(g)}</b>
          <span
            className="clip"
            data-need={g.waiting ? "ask" : g.failed?.length ? "failed" : undefined}
            {...tip(line, { clipped: true })}
          >
            {line}
          </span>
        </span>
        {unread > 0 && (
          <span className="thread-new" {...tip(t("rail.unread", { count: unread }))}>
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {menu && items.length > 0 && (
        <ContextMenu
          label={t("header.folderActions")}
          items={items}
          pos={menu.pos}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) menu.row.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}
