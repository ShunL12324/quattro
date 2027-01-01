// What belongs to the whole project, in its head: its members and its documents. Each opens in the side panel; pressed
// again it gives the panel back.
import { useTranslation } from "react-i18next";

import { PROJECT_PLACES } from "../lib/model/navigation";
import { actions, placeAlone, useStore } from "../lib/store";

export function ProjectPlaces({ onPick }: { onPick?: () => void }) {
  const { t } = useTranslation(["app", "panel"]);
  const open = useStore((s) => (s.panelOpen && !s.schedulesOpen ? placeAlone(s) : null));
  return (
    <div className="project-places" role="group" aria-label={t("threads.places")}>
      {PROJECT_PLACES.map((place) => (
        <button
          key={place}
          type="button"
          className="btn ghost"
          data-place={place}
          aria-pressed={open === place}
          onClick={() => {
            onPick?.();
            if (open === place) actions.closePlace();
            else actions.openPlace(place);
          }}
        >
          {t(`panel:tabs.${place}`)}
        </button>
      ))}
    </div>
  );
}
