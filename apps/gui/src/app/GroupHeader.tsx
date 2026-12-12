// The current group's header, the top of the conversation card (design/js/pages/shell.js `head`): its
// mark, name and what it is (a group chat here, or which paired computer it lives on), the 待你决定 pin
// while a decision waits out of view, and the side-panel toggle.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { arrive, reduced } from "../design/motion";
import type { Message } from "../lib/api";
import { plain } from "../lib/format";
import { actions, EMPTY, useStore } from "../lib/store";
import { isMac } from "./platform";
import { HostLabel } from "./Rail";

export function GroupHeader() {
  const { t } = useTranslation("app");
  const group = useStore((s) => s.groups.find((g) => g.id === s.active));
  const view = useStore((s) => s.view);
  const host = useStore((s) => (group?.host === undefined ? undefined : s.hosts.find((h) => h.id === group.host)));
  const order = useStore((s) => s.groups.map((g) => g.id).join());
  const id = group?.id;
  const inner = useRef<HTMLDivElement>(null);
  const shown = useRef<number | null>(null);

  // A group switch: the heading arrives from the side of the rail the selection came from.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = id ?? null;
    if (before === null || id === undefined || before === id) return;
    const ids = order.split(",").map(Number);
    arrive(inner.current, 0, ids.indexOf(id) < ids.indexOf(before) ? -10 : 10);
  }, [id, order]);

  if (!group) return null;
  const chat = view === "chat";
  return (
    <header className="group-head">
      <div className="heading-in" ref={inner}>
        <span className="group-icon">
          <Icon name="folder" size={20} />
        </span>
        <div className="heading-copy">
          <h2 className="clip" title={group.cwd}>
            {group.name}
          </h2>
          {chat && !host && <small>{t("header.subtitle")}</small>}
        </div>
        {host && (
          // a paired computer's group: which computer, and whether it can be reached now
          <span className="host-label meta" role="status" title={host.address}>
            <HostLabel host={host} />
          </span>
        )}
        <span className="grow" />
        {chat && <DecisionPin groupId={group.id} />}
        {chat && <PanelToggle />}
      </div>
    </header>
  );
}

function PanelToggle() {
  const { t } = useTranslation("app");
  const open = useStore((s) => s.panelOpen);
  const label = t("header.togglePanel", { keys: `${isMac ? "⌘" : "Ctrl"} \\` });
  return (
    <button
      className="tool"
      aria-expanded={open}
      title={label}
      aria-label={label}
      onClick={() => actions.togglePanel()}
    >
      <Icon name="panel" size={18} />
    </button>
  );
}

/** The conversation's scroller (features/chat/ChatView.tsx). */
const scroller = () => document.querySelector<HTMLElement>(".chat-scroll");

/**
 * 待你决定 beside the title: the oldest decision waiting on the boss, shown while its message is out of
 * the conversation's view (scrolled away, or older than what is loaded). Clicking loads the chat back to
 * it if needed, then brings it to the middle.
 */
function DecisionPin({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["app", "common"]);
  const asks = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const ask = asks[0];
  const [inView, setInView] = useState(false);

  useEffect(() => {
    if (!ask) return;
    const update = () => {
      const box = scroller()?.getBoundingClientRect();
      const r = document.getElementById(`m${ask.id}`)?.getBoundingClientRect();
      setInView(!!box && !!r && r.top < box.bottom && r.bottom > box.top);
    };
    update();
    // the scroller is the chat's, which mounts and loads after the header: follow scrolls anywhere
    document.addEventListener("scroll", update, { capture: true, passive: true });
    window.addEventListener("resize", update);
    const later = requestAnimationFrame(update);
    return () => {
      document.removeEventListener("scroll", update, { capture: true });
      window.removeEventListener("resize", update);
      cancelAnimationFrame(later);
    };
  }, [ask]);

  if (!ask || inView) return null;
  // the question's first line, as plain text
  const source = ask.ask?.prompt ?? ask.text;
  const subject = plain(source.split("\n").find((line) => line.trim()) ?? source);
  const label = `${t("common:flag.needs")} · ${subject}`;
  const jump = async () => {
    await actions.loadThrough(groupId, ask.id);
    // two frames for the older pages to render; focus stops the chat keeping to its bottom
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const target = document.getElementById(`m${ask.id}`);
        if (!target) return;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "center", behavior: reduced() ? "instant" : "smooth" });
        target.classList.remove("flash");
        void target.offsetWidth; // restart the animation
        target.classList.add("flash");
      }),
    );
  };
  return (
    <button className="pin" title={label} aria-label={label} onClick={() => void jump()}>
      <Icon name="beacon" size={16} />
      <span className="clip">
        {t("common:flag.needs")}
        <span className="pin-subject"> · {subject}</span>
      </span>
      <Icon name="arrow-right" size={14} />
    </button>
  );
}
