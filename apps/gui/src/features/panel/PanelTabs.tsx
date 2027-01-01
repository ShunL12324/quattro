// The side panel's tabs, each a word: what does not fit goes into the "…" menu, from the right; the chosen one always
// stands in the row. The menu also holds the commits, the project's settings, and the views to show together.
// The project's members and documents (from its head) have no tab: alone, they have their name and a way back there.
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { fitPlaces, type PanelPlace, panelPlaces, type PanelTab } from "../../lib/model/navigation";
import { actions, PANEL_VIEWS, type PanelView, placeAlone, useStore } from "../../lib/store";
import { type Action, Actions } from "../../ui/Actions";
import { Seg } from "../../ui/Seg";
import { useProjectTabs } from "./useProjectTabs";

export function PanelTabs({ project }: { project: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const place = useStore(placeAlone);
  const together = useTogether(project);
  if (!place) return <Tabs project={project} together={together} />;
  return (
    <div className="panel-top" data-tauri-drag-region="deep">
      <div className="panel-tabs-row">
        <button type="button" className="btn ghost mini" onClick={actions.closePlace}>
          <Icon name="back" size={14} />
          {t("common:action.back")}
        </button>
        <h2 className="panel-place-name">{t(`tabs.${place}`)}</h2>
        <Actions compact label={t("more")} items={[together]} />
      </div>
    </div>
  );
}

/** What can be shown under each other. (What you are on is not offered beside itself; of several each can be taken
 *  away. The project's tabs have one place, so its documents are offered while none of the others has it.) */
function useTogether(project: number): Action {
  const { t } = useTranslation("panel");
  const views = useStore((s) => s.panelViews);
  const { tab } = useProjectTabs(project);
  const several = PANEL_VIEWS.filter((v) => views[v]).length > 1;
  const tabs: PanelTab[] = views.project || tab === "library" ? [tab] : [tab, "library"];
  const offered: { id: PanelPlace; view: PanelView; tab?: PanelTab; on: boolean }[] = [
    { id: "tasks", view: "tasks", on: views.tasks },
    { id: "members", view: "members", on: views.members },
    ...tabs.map((id) => ({ id, view: "project" as const, tab: id, on: views.project })),
  ];
  return {
    id: "together",
    label: t("together"),
    separatorBefore: true,
    children: offered
      .filter((o) => several || !o.on)
      .map((o) => ({
        id: o.id,
        label: t(`tabs.${o.id}`),
        selected: o.on,
        onSelect: () => actions.toggleView(o.view, o.on ? undefined : o.tab),
      })),
  };
}

function Tabs({ project, together }: { project: number; together: Action }) {
  const { t } = useTranslation("panel");
  const views = useStore((s) => s.panelViews);
  const { shown, tab } = useProjectTabs(project);
  const chosen = PANEL_VIEWS.filter((v) => views[v]).map((v): PanelPlace => (v === "project" ? tab : v));
  const { row, menu } = panelPlaces(shown, chosen);
  const candidates: PanelPlace[] = [...row, ...menu.filter((v) => chosen.includes(v))];
  const all: PanelPlace[] = [...row, ...menu];
  const { box, widths, room } = useWidths(all.join());
  const fit =
    room > 0
      ? fitPlaces(
          candidates.map((v) => [v, widths[v] ?? 0]),
          chosen,
          room,
          0,
        )
      : candidates;
  const items: Action[] = [
    ...all
      .filter((v) => !fit.includes(v))
      .map((v) => ({ id: v, label: t(`tabs.${v}`), onSelect: () => actions.choosePlace(v) })),
    together,
  ];
  return (
    <div className="panel-top" data-tauri-drag-region="deep">
      <div className="panel-tabs-row" ref={box}>
        <Seg
          className="panel-tabs"
          label={t("tabs.label")}
          value={chosen[0]}
          together={chosen.length > 1 ? chosen : undefined}
          onChange={actions.choosePlace}
          options={fit.map((v) => ({
            value: v,
            label: (
              <span className="panel-tab-label" data-label={t(`tabs.${v}`)}>
                {t(`tabs.${v}`)}
              </span>
            ),
          }))}
        />
        <Actions compact label={t("more")} items={items} />
        {/* every tab once more, unseen: how wide it would be */}
        <div className="panel-tabs-measure" aria-hidden="true">
          {all.map((v) => (
            <span key={v} className="panel-tab-label" data-place={v} data-label={t(`tabs.${v}`)} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** What each tab needs, and what the row has for them beside the menu's button. Read when the row's or a word's size
 *  changes. */
function useWidths(places: string) {
  const box = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState<{ widths: Record<string, number>; room: number }>({ widths: {}, room: 0 });
  useLayoutEffect(() => {
    const row = box.current;
    if (!row) return;
    const words = [...row.querySelectorAll<HTMLElement>("[data-place]")];
    const measure = () => {
      const style = getComputedStyle(row);
      const menu = row.querySelector<HTMLElement>(":scope > .tool")?.offsetWidth ?? 0;
      const room = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - menu;
      // (the panel is folded away: what was read stays)
      if (!(room > 0)) return;
      const widths = Object.fromEntries(words.map((w) => [w.dataset.place!, w.getBoundingClientRect().width]));
      setRead((was) =>
        was.room === room && words.every((w) => was.widths[w.dataset.place!] === widths[w.dataset.place!])
          ? was
          : { widths, room },
      );
    };
    measure();
    let frame = 0;
    const watch = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    watch.observe(row);
    for (const w of words) watch.observe(w);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  }, [places]);
  return { box, ...read };
}
