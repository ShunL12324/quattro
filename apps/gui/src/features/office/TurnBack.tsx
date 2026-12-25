// Turns the rooms back to the angle they are drawn at. Only there while they are turned, and drawn live
// (design/css/office.css).
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { tip } from "../../ui/tooltip";
import { goHome, isHome, onView } from "./live/view";

export function TurnBack() {
  const { t } = useTranslation("app");
  const home = useSyncExternalStore(onView, isHome);
  if (home) return null;
  return (
    <button
      type="button"
      className="tool mini turn-back"
      {...tip(t("office.turnBack"))}
      aria-label={t("office.turnBack")}
      onClick={goHome}
    >
      <Icon name="restore" size={16} />
    </button>
  );
}
