// The new look's side panel (#card-1197): one page without tabs, scrolling as a whole. Each thread's page keeps what
// was folded, the file that was open and where it was scrolled to.
import { type UIEvent, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { type Group } from "../../lib/api";
import { TeamPage } from "./TeamPage";
import { ThreadPage } from "./ThreadPage";

const scrolled = new Map<number, number>();

export function SidePanel({ group }: { group: Group }) {
  const { t } = useTranslation("panel");
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current!.scrollTop = scrolled.get(group.id) ?? 0;
  }, [group.id]);
  return (
    <aside className="panel rp" data-tauri-drag-region>
      <div
        ref={scroll}
        className="rp-scroll"
        onScroll={(e: UIEvent<HTMLElement>) => scrolled.set(group.id, e.currentTarget.scrollTop)}
      >
        <div className="rp-pagebody" key={group.id}>
          {group.draft ? (
            <p className="rp-quiet rp-first">{t("thread.draft")}</p>
          ) : group.project === undefined ? (
            <TeamPage group={group} />
          ) : (
            <ThreadPage group={group} />
          )}
        </div>
      </div>
    </aside>
  );
}
