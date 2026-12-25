// The new look's column beside the conversation (#card-1203): Headquarters on top, apart from the threads under it,
// and at the foot the project's own pages.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { plain } from "../lib/format";
import { prepares } from "../lib/prepare";
import { actions, useStore } from "../lib/store";
import { threadTitle } from "../lib/threads";
import { ContextMenu } from "../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../ui/contextMenu";
import { tip } from "../ui/tooltip";
import { folderActions } from "./folderActions";

/** The project's own chat, above its threads and not one of them. It says who is at work in the whole project, or
 *  what it asks the boss. */
export function HeadquartersCard({ project, onPick }: { project: number; onPick?: () => void }) {
  const { t } = useTranslation(["app", "common"]);
  const g = useStore((s) => s.groups.find((x) => x.id === project));
  const here = useStore((s) => s.active === project);
  const unread = useStore((s) => (here ? 0 : (s.unread[project] ?? 0)));
  const draft = useStore((s) => (here ? "" : (s.drafts[project]?.text ?? "").trim()));
  const question = useStore((s) => {
    const asks = s.asks[project];
    return asks?.[asks.length - 1]?.text;
  });
  const working = useStore(
    (s) =>
      new Set(
        s.groups
          .filter((x) => (x.id === project || x.project === project) && !x.closed_at)
          .flatMap((x) => x.at_work ?? []),
      ).size,
  );
  const [menu, setMenu] = useState<{ pos: { x: number; y: number }; row: HTMLElement } | null>(null);
  if (!g) return null;
  const items = folderActions(g, t);
  const failed = g.waiting ? [] : (g.failed ?? []);
  const line = g.waiting
    ? question
      ? plain(question)
      : t("rail.decide")
    : failed.length
      ? t("threads.line", { who: failed.join(t("common:listSeparator")), text: t("threads.failed") })
      : draft
        ? t("threads.line", { who: t("threads.draft"), text: draft })
        : working
          ? t("office.working", { count: working })
          : t("office.allFree");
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
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          setMenu({ pos: anchorFromElement(e.currentTarget), row: e.currentTarget });
        }}
      >
        <Icon name="grid" size={18} />
        <span className="hq-text">
          <b>{threadTitle(g)}</b>
          <span
            className="clip"
            data-need={g.waiting ? "ask" : failed.length ? "failed" : undefined}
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

const PLACES = [
  ["files", "folder"],
  ["graph", "history"],
  ["library", "book"],
  ["settings", "gear"],
] as const;

/** The project's own pages: the same in all its threads, always in view. */
export function Places({ onPick }: { onPick?: () => void }) {
  const { t } = useTranslation(["app", "panel"]);
  const open = useStore((s) => s.place);
  return (
    <nav className="places" aria-label={t("threads.places")}>
      {PLACES.map(([place, icon]) => (
        <button
          key={place}
          type="button"
          aria-pressed={open === place}
          onClick={() => {
            onPick?.();
            if (open === place) actions.closePlace();
            else actions.showTab(place);
          }}
        >
          <Icon name={icon} size={16} />
          <span className="clip">{t(`panel:tabs.${place}`)}</span>
        </button>
      ))}
    </nav>
  );
}
