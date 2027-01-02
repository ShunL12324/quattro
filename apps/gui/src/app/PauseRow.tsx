// In the rail's foot, only while something on this computer is paused: it says so, and the members go on from here.
// One press is enough for everything or for a single project; several projects open a menu.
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
  const waiting = waitingIn(pause, pause.all || !herePaused ? undefined : here);
  const state = pause.all
    ? t("pause.allPaused")
    : herePaused
      ? t("pause.paused")
      : t("pause.somePaused", { count: pause.projects.length });
  const label = waiting ? `${state} · ${t("pause.waiting", { count: waiting })}` : state;
  const rowLabel = waiting ? `${t("pause.paused")} · ${t("pause.waiting", { count: waiting })}` : state;

  if (!pause.all && !pause.projects.length) return null;
  const only = pause.projects.length === 1 ? pause.projects[0].project : undefined;
  const direct = !!pause.all || only !== undefined;

  const items: Action[] = pause.projects.map((p) => ({
    id: `on-${p.project}`,
    label: t("pause.goOnProject", { name: nameOf(p.project) }),
    icon: "play",
    onSelect: () => void actions.goOn(p.project),
  }));

  return (
    <>
      <button
        ref={row}
        type="button"
        className="nav-row rail-util pause-row"
        aria-haspopup={direct ? undefined : "menu"}
        aria-expanded={direct ? undefined : !!menu}
        aria-label={label}
        {...tip(
          pause.all
            ? `${label} · ${t("pause.goOnTip")}`
            : only !== undefined
              ? `${label} · ${t("pause.goOnProject", { name: nameOf(only) })}`
              : label,
        )}
        onClick={(e) => {
          if (direct) return void actions.goOn(pause.all ? null : only!);
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: Math.round(r.left), y: Math.round(r.top) });
        }}
      >
        <Icon name={direct ? "play" : "pause"} size="control" />
        <span className="wide pause-body">
          <span className="clip pause-text">{rowLabel}</span>
          {direct && <span className="pause-go">{t("pause.goOn")}</span>}
        </span>
      </button>
      {menu && (
        <ContextMenu
          label={label}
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
