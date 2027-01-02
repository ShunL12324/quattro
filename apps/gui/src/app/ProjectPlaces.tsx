// What belongs to the whole project, in its head: its members, its documents and its settings. Each opens in a large
// window (PlaceWindows.tsx).
import { useTranslation } from "react-i18next";

import { PROJECT_PLACES } from "../lib/model/navigation";
import { actions } from "../lib/store";

export function ProjectPlaces({ onPick }: { onPick?: () => void }) {
  const { t } = useTranslation(["app", "panel"]);
  return (
    <div className="project-places" role="group" aria-label={t("threads.places")}>
      {PROJECT_PLACES.map((place) => (
        <button
          key={place}
          type="button"
          className="btn ghost"
          data-place={place}
          onClick={() => {
            onPick?.();
            actions.openPlace(place);
          }}
        >
          {t(`panel:tabs.${place}`)}
        </button>
      ))}
    </div>
  );
}
