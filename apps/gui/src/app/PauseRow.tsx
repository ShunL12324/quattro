// Pause in the rail's foot: a project or everything on this computer stops, and goes on where it was. While
// everything is paused one press goes on; otherwise the row opens a menu with what can be paused and what can go on.
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { isPaused, waitingIn } from "../lib/pause";
import { actions, useStore } from "../lib/store";
import { projectOf } from "../lib/threads";
import { type Action, ContextMenu } from "../ui/Actions";
import { tip } from "../ui/tooltip";

export function PauseRow() {
  const { t } = useTranslation("app");
  const pause = useStore((s) => s.pause);
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const row = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const open = groups.find((g) => g.id === active);
  const here = open && open.host === undefined ? projectOf(open) : undefined;
  const nameOf = (project: number) => groups.find((g) => g.id === project)?.name ?? "";
  const herePaused = isPaused(pause, groups, here ?? null);
  const some = pause.projects.length > 0;
  const waiting = waitingIn(pause, pause.all || !herePaused ? undefined : here);
  const state = pause.all
    ? t("pause.allPaused")
    : herePaused
      ? t("pause.paused")
      : some
        ? t("pause.somePaused", { count: pause.projects.length })
        : t("pause.pause");
  const label = waiting ? `${state} · ${t("pause.waiting", { count: waiting })}` : state;

  const items: Action[] = pause.projects.map((p) => ({
    id: `on-${p.project}`,
    label: t("pause.goOnProject", { name: nameOf(p.project) }),
    icon: "play",
    onSelect: () => void actions.goOn(p.project),
  }));
  if (here !== undefined && !herePaused)
    items.push({
      id: "project",
      label: t("pause.project", { name: nameOf(here) }),
      icon: "pause",
      onSelect: () => void actions.pause(here),
    });
  items.push({ id: "all", label: t("pause.all"), icon: "pause", onSelect: () => void actions.pause(null) });

  return (
    <>
      <button
        ref={row}
        type="button"
        className="nav-row rail-util"
        aria-haspopup={pause.all ? undefined : "menu"}
        aria-expanded={pause.all ? undefined : !!menu}
        {...tip(pause.all ? t("pause.goOnTip") : some ? label : t("pause.tip"))}
        onClick={(e) => {
          if (pause.all) return void actions.goOn(null);
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: Math.round(r.left), y: Math.round(r.top) });
        }}
      >
        <Icon name={pause.all ? "play" : "pause"} size={18} />
        <span className="wide clip fill">{label}</span>
        {pause.all && <span className="wide">{t("pause.goOn")}</span>}
      </button>
      {menu && (
        <ContextMenu
          label={t("pause.pause")}
          items={items}
          pos={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) row.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}
