// The current group's header: name, 对话/看板, side-panel toggle.

import { Icon } from "../design";
import { groupMark } from "../design/helpers";
import { actions, useStore } from "../lib/store";
import { Seg } from "../ui/Seg";
import { isMac } from "./platform";
/** The current group's name and view controls, above its conversation and side panel
 * (group settings sit at the bottom of the side panel).
 * Name on the left; the controls sit at a fixed spot on the right so they never move with the name. */
export function GroupHeader() {
  const group = useStore((s) => s.groups.find((g) => g.id === s.active));
  const view = useStore((s) => s.view);
  const panelOpen = useStore((s) => s.panelOpen);
  const openChanges = useStore((s) => s.openChanges);
  if (!group) return null;
  const waiting = group.waiting ?? 0;
  const page = view === "chat" || view === "board" ? view : "none";
  return (
    <header className="ghead">
      <div className="ghead-name">
        <span className="gm">{groupMark(group.name)}</span>
        <b title={group.cwd}>{group.name}</b>
      </div>
      <div className="ghead-tools">
        <Seg
          small
          value={page}
          onChange={(v) => actions.setView(v as "chat" | "board")}
          options={[
            {
              value: "chat",
              label: (
                <>
                  <Icon name="chat" size={14} />
                  对话
                </>
              ),
            },
            {
              value: "board",
              label: (
                <>
                  <Icon name="board" size={14} />
                  看板
                </>
              ),
            },
          ]}
        />
        <button
          className={`btn btn--sm btn--ghost ghead-changes ${openChanges ? "on" : ""}`}
          aria-pressed={openChanges}
          title="团队改了哪些文件"
          onClick={() => actions.showChanges(!openChanges)}
        >
          <Icon name="branch" size={14} />
          改动
        </button>
        <button
          // only the conversation has a side panel; elsewhere the button keeps its place, unseen
          className={`icon-btn ghead-panel ${panelOpen && view === "chat" ? "on" : ""} ${view !== "chat" ? "is-away" : ""}`}
          aria-hidden={view !== "chat"}
          aria-expanded={panelOpen}
          title={`收起 / 展开侧栏（${isMac ? "⌘" : "Ctrl"} + \\）`}
          onClick={() => actions.togglePanel()}
        >
          <Icon name="panel" size={16} />
          {!panelOpen && view === "chat" && waiting > 0 && <span className="count count--needs">{waiting}</span>}
        </button>
      </div>
    </header>
  );
}
