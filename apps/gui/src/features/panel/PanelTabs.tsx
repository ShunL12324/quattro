// The side panel's tabs, each a word: what does not fit goes into the "…" menu, from the right; the chosen one always
// stands in the row.
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { fitPages } from "../../lib/model/navigation";
import { actions } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { Seg } from "../../ui/Seg";
import { useProjectTabs } from "./useProjectTabs";

/** What the "…" button takes from the row once something does not fit. */
const MENU = 32;

export function PanelTabs({ project }: { project: number }) {
  const { t } = useTranslation("panel");
  const { pages, page } = useProjectTabs(project);
  const { box, widths, room } = useWidths(pages.join());
  const fitting = (space: number) =>
    fitPages(
      pages.map((v) => [v, widths[v] ?? 0]),
      page,
      space,
    );
  const whole = room > 0 ? fitting(room) : pages;
  const fit = whole.length === pages.length ? pages : fitting(room - MENU);
  const rest = pages.filter((v) => !fit.includes(v));
  return (
    <div className="panel-top" data-tauri-drag-region="deep">
      <div className="panel-tabs-row" ref={box}>
        <Seg
          className="panel-tabs"
          label={t("tabs.label")}
          value={page}
          onChange={actions.showPage}
          options={fit.map((v) => ({
            value: v,
            label: (
              <span className="panel-tab-label" data-label={t(`tabs.${v}`)}>
                {t(`tabs.${v}`)}
              </span>
            ),
          }))}
        />
        {rest.length > 0 && (
          <Actions
            compact
            label={t("more")}
            items={rest.map((v) => ({ id: v, label: t(`tabs.${v}`), onSelect: () => actions.showPage(v) }))}
          />
        )}
        {/* every tab once more, unseen: how wide it would be */}
        <div className="panel-tabs-measure" aria-hidden="true">
          {pages.map((v) => (
            <span key={v} className="panel-tab-label" data-place={v} data-label={t(`tabs.${v}`)} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** What each tab needs, and what the row has for them. Read when the row's or a word's size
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
      const room = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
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
