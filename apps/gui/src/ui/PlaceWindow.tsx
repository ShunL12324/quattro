// The large window one of the project's places opens in: what changed, the members, the knowledge, the settings. All
// have the same title row; what has something to read stands in two columns (PlaceColumns), the rest in one.
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { type Place } from "../lib/model/navigation";
import { DialogLayer } from "./Dialog";
import { tip } from "./tooltip";

export function PlaceWindow({
  place,
  title,
  onClose,
  children,
}: {
  place: Place;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // a setting still being typed in saves as it is left
  const close = () => {
    const at = document.activeElement;
    if (at instanceof HTMLElement && "saves" in at.dataset) at.blur();
    onClose();
  };
  return (
    <DialogLayer title={title} onClose={close} focusField={false}>
      <div className="sheet-dialog place-window" data-dialog="place" data-place={place}>
        <div className="spread modal-title">
          <h2 className="clip">{title}</h2>
          <span className="line modal-title-tools">
            <button
              type="button"
              className="tool"
              aria-label={t("action.close")}
              {...tip(t("action.close"))}
              onClick={close}
            >
              <Icon name="close" size={18} />
            </button>
          </span>
        </div>
        {children}
      </div>
    </DialogLayer>
  );
}

/** A list on the left, what is open from it on the right. */
export function PlaceColumns({ list, reader }: { list: ReactNode; reader: ReactNode }) {
  return (
    <div className="place-columns">
      <div className="place-list">{list}</div>
      <div className="place-reader">{reader}</div>
    </div>
  );
}
