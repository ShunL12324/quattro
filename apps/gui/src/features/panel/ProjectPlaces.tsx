// The new look (#card-1197): the project's own pages, opened from the four entries under the threads. They show in
// the place of the chat, which waits under them as it is. A page opened once stays rendered: its open file, folder
// and scroll are there again. Esc or the cross brings the chat back.
import { Activity, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { actions, type Place, useStore } from "../../lib/store";
import { pushLayer } from "../../ui/dialogLayers";
import { tip } from "../../ui/tooltip";
import { TabPane } from "./TabPane";

/** The pages of one project; `groupId`: the project's. */
export function ProjectPlaces({ groupId }: { groupId: number }) {
  const { t } = useTranslation("panel");
  const place = useStore((s) => s.place);
  const [seen, setSeen] = useState<Place[]>([]);
  if (place && !seen.includes(place)) setSeen([...seen, place]);
  return seen.map((kind) => (
    <Activity key={kind} mode={kind === place ? "visible" : "hidden"}>
      <PlacePage label={kind === "settings" ? t("places.settings") : t(`tabs.${kind}`)}>
        <TabPane tab={kind} label={t(`tabs.${kind}`)} groupId={groupId} seq={0} />
      </PlacePage>
    </Activity>
  ));
}

function PlacePage({ label, children }: { label: string; children: ReactNode }) {
  const { t } = useTranslation();
  const page = useRef<HTMLElement>(null);
  // Esc closes it, after a file or a dialog that lies on it (runs again each time the page shows)
  useLayoutEffect(() => pushLayer({ el: page.current!, page: true, close: actions.closePlace }), []);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    page.current!.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <section ref={page} className="place-page" tabIndex={-1} aria-label={label}>
      <header className="place-head">
        <h2 className="clip">{label}</h2>
        <button
          type="button"
          className="tool mini"
          aria-label={t("action.close")}
          {...tip(t("action.close"))}
          onClick={actions.closePlace}
        >
          <Icon name="close" size={14} />
        </button>
      </header>
      {children}
    </section>
  );
}
