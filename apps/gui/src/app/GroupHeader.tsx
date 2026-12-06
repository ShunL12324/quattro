// The current group's header: its name, and the side-panel toggle (tasks, changes, files and
// settings live in the panel's tabs).
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { groupMark } from "../design/helpers";
import { actions, useStore } from "../lib/store";
import { isMac } from "./platform";

export function GroupHeader() {
  const { t } = useTranslation("app");
  const group = useStore((s) => s.groups.find((g) => g.id === s.active));
  const view = useStore((s) => s.view);
  const panelOpen = useStore((s) => s.panelOpen);
  if (!group) return null;
  const waiting = group.waiting ?? 0;
  return (
    <header className="ghead">
      <div className="ghead-name">
        <span className="gm">{groupMark(group.name)}</span>
        <b title={group.cwd}>{group.name}</b>
      </div>
      <div className="ghead-tools">
        {view === "chat" && (
          <button
            className={`icon-btn ghead-panel ${panelOpen ? "on" : ""}`}
            aria-expanded={panelOpen}
            title={t("header.togglePanel", { keys: `${isMac ? "⌘" : "Ctrl"} + \\` })}
            onClick={() => actions.togglePanel()}
          >
            <Icon name="panel" size={16} />
            {!panelOpen && waiting > 0 && <span className="count count--needs">{waiting}</span>}
          </button>
        )}
      </div>
    </header>
  );
}
