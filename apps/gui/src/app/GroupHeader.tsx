// The current group's header, the top of the conversation card (design/js/pages/shell.js `head`): its
// mark, name and what it is (a group chat here, or which paired computer it lives on), the 待你决定 pin
// (one decision out of view, or the count of several with their list), and the side-panel toggle.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { arrive, reduced } from "../design/motion";
import type { Message } from "../lib/api";
import { hhmm, plain } from "../lib/format";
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

/** A decision's question as one plain line (the first line of its prompt). */
function subjectOf(ask: Message) {
  const source = ask.ask?.prompt ?? ask.text;
  return plain(source.split("\n").find((line) => line.trim()) ?? source);
}

/** Loads the chat back to a message if needed, then brings it to the middle and flashes it. */
async function jumpTo(groupId: number, id: number) {
  await actions.loadThrough(groupId, id);
  // two frames for the older pages to render; focus stops the chat keeping to its bottom
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const target = document.getElementById(`m${id}`);
      if (!target) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: reduced() ? "instant" : "smooth" });
      target.classList.remove("flash");
      void target.offsetWidth; // restart the animation
      target.classList.add("flash");
    }),
  );
}

/**
 * 待你决定 beside the title. One decision: shown while its message is out of the conversation's view
 * (scrolled away, or older than what is loaded); clicking jumps to it. Two or more: always shown with
 * their count, and clicking lists each question's first line, oldest first; picking one jumps to it.
 */
function DecisionPin({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["app", "common"]);
  const asks = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const waiting = useMemo(() => [...asks].sort((a, b) => a.id - b.id), [asks]);
  const ask = waiting[0];
  const many = waiting.length > 1;
  const [inView, setInView] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const pin = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!ask || many) return;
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
  }, [ask, many]);

  // the list hangs below the pin, its right edge on the pin's, as tall as the window leaves room for
  useLayoutEffect(() => {
    const el = list.current;
    if (!listOpen || !el || !pin.current) return;
    const place = () => {
      const r = pin.current!.getBoundingClientRect();
      el.style.top = `${r.bottom + 6}px`;
      el.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
      el.style.maxHeight = `${Math.max(70, window.innerHeight - r.bottom - 20)}px`;
    };
    place();
    arrive(el, 0, -6);
    el.querySelector("button")?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [listOpen]);

  if (!ask || (!many && inView)) return null;
  const needs = t("common:flag.needs");
  if (!many) {
    const subject = subjectOf(ask);
    const label = `${needs} · ${subject}`;
    return (
      <button className="pin" title={label} aria-label={label} onClick={() => void jumpTo(groupId, ask.id)}>
        <Icon name="beacon" size={16} />
        <span className="clip">
          {needs}
          <span className="pin-subject"> · {subject}</span>
        </span>
        <Icon name="arrow-right" size={14} />
      </button>
    );
  }
  const label = t("header.decisions", { count: waiting.length });
  return (
    <>
      <button
        ref={pin}
        className="pin multiple"
        title={label}
        aria-label={label}
        aria-expanded={listOpen}
        popoverTarget={listId}
      >
        <Icon name="beacon" size={16} />
        <span className="clip">{needs}</span>
        <b>{waiting.length}</b>
        <Icon name="chevron-down" size={14} />
      </button>
      <div
        ref={list}
        id={listId}
        popover="auto"
        className="decision-list"
        role="group"
        aria-label={t("header.decisionList")}
        onToggle={(e) => setListOpen(e.newState === "open")}
      >
        {waiting.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => {
              list.current?.hidePopover();
              void jumpTo(groupId, m.id);
            }}
          >
            <span className="clip grow">{subjectOf(m)}</span>
            <time dateTime={m.created_at}>{hhmm(m.created_at)}</time>
          </button>
        ))}
      </div>
    </>
  );
}
