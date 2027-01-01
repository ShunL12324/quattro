// Group header (Silver 40926a7 + #833/#837): the thread's title, remote host pill, 待你决定 pin
// (1-item jump or N-item popover), the thread's menu, and the in-chat find bar. Also exports PanelToggle.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { arrive } from "../design/motion";
import { chatFind, getChatFind, isFindShortcut, useChatFind } from "../features/chat/chatFind";
import { ChatFindBar } from "../features/chat/ChatFindBar";
import type { Message } from "../lib/api";
import { chatMessageId, jumpToMessage as jumpTo } from "../lib/focus";
import { askPrompt, hhmm, plain } from "../lib/format";
import { isMac } from "../lib/platform";
import { actions, EMPTY, getState, useStore } from "../lib/store";
import { mainOf } from "../lib/threads";
import { tip } from "../ui/tooltip";
import { HeadingLine, HeadingOwner } from "./HeadingWords";
import { HostLabel } from "./Rail";
import { ChatMenu, ThreadHeading } from "./Threads";
import { useHeadingRoom } from "./useHeadingRoom";

export function GroupHeader() {
  const group = useStore((s) => s.groups.find((g) => g.id === s.active));
  const host = useStore((s) => (group?.host === undefined ? undefined : s.hosts.find((h) => h.id === group.host)));
  const find = useChatFind();
  const id = group?.id;
  const [renaming, setRenaming] = useState<number | null>(null);
  const inner = useRef<HTMLDivElement>(null);
  const shown = useRef<number | null>(null);

  useHeadingRoom(inner, id);

  // Close find when switching groups.
  useEffect(() => {
    const activeFind = getChatFind().groupId;
    if (activeFind !== null && activeFind !== id) {
      chatFind.close(false, false);
    }
  }, [id]);

  // Global Ctrl/⌘F to open in-chat find and Escape to close & return to pre-search scroll position.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (document.querySelector("dialog[open]")) return;
      const st = getState();
      if (st.active === null) return;
      if (isFindShortcut(e, isMac)) {
        e.preventDefault();
        chatFind.open(st.active);
        return;
      }
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        getChatFind().groupId === st.active &&
        !document.querySelector(":popover-open, .picker")
      ) {
        e.preventDefault();
        chatFind.close(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // A project switch: the heading arrives from the side of the rail the selection came from.
  // Between threads of one project, keep the header still (design/page-rules.md).
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = id ?? null;
    if (before === null || id === undefined || before === id) return;
    const { groups, hosts } = getState();
    const prevProject = mainOf(groups, before);
    const nextProject = mainOf(groups, id);
    if (prevProject === nextProject) return;
    const railOrder = [
      ...groups.filter((g) => g.host === undefined && g.project === undefined).map((g) => g.id),
      ...hosts
        .filter((h) => h.name)
        .flatMap((h) => groups.filter((g) => g.host === h.id && g.project === undefined).map((g) => g.id)),
    ];
    const fromIdx = railOrder.indexOf(prevProject);
    const toIdx = railOrder.indexOf(nextProject);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    arrive(inner.current, 0, toIdx < fromIdx ? -10 : 10);
  }, [id]);

  if (!group) return null;

  const findOpen = find.groupId === group.id;

  return (
    // the header row is the window's title bar here: it drags the window (its buttons still click)
    <header className="group-head" data-tauri-drag-region="deep">
      <div className={`heading-in${findOpen ? " finding" : ""}`} ref={inner}>
        <div className="heading-words">
          <div className="heading-line">
            <ThreadHeading
              group={group}
              renaming={renaming === group.id}
              onRenaming={(on) => setRenaming(on ? group.id : null)}
            />
            <HeadingOwner group={group} />
          </div>
          <HeadingLine group={group} />
        </div>
        {host && (
          <button
            type="button"
            className="host-button"
            {...tip(`${host.name} · ${host.address}`)}
            onClick={() => actions.appSettings("remote")}
          >
            <HostLabel host={host} />
          </button>
        )}
        <span className="fill" />
        <DecisionPin groupId={group.id} />
        <ChatMenu key={group.id} group={group} onRename={() => setRenaming(group.id)} />
        {findOpen && <ChatFindBar groupId={group.id} />}
      </div>
    </header>
  );
}

/** Right-panel toggle positioned at the dock's left edge (Silver 40926a7 & #7387). */
export function PanelToggle() {
  const { t } = useTranslation("app");
  const open = useStore((s) => s.panelOpen);
  const label = t("header.togglePanel", { keys: `${isMac ? "⌘" : "Ctrl"} \\` });
  return (
    <button
      type="button"
      className="ib dock-toggle"
      aria-expanded={open}
      {...tip(label)}
      aria-label={label}
      onClick={() => actions.togglePanel()}
    >
      <Icon name="panel" size={18} />
    </button>
  );
}

/** A decision's question as one plain line (the first line of its prompt). */
function subjectOf(ask: Message) {
  const source = askPrompt(ask);
  return plain(source.split("\n").find((line) => line.trim()) ?? source);
}

/**
 * 待你决定 beside the title. One decision: shown while its message is out of the conversation's view
 * (scrolled away, or older than what is loaded); clicking jumps to it. Two or more: always shown with
 * their count, and clicking lists each question's first line, oldest first; picking one jumps to it.
 */
function DecisionPin({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["app", "common"]);
  const asks = useStore<Message[]>((s) => s.asks[groupId] ?? EMPTY);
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
    const seen = new IntersectionObserver((entries) => setInView(entries[entries.length - 1].isIntersecting));
    let row: HTMLElement | null = null;
    const attach = () => {
      const next = document.getElementById(chatMessageId(groupId, ask.id));
      if (next === row) return;
      if (row) seen.unobserve(row);
      row = next;
      if (row) seen.observe(row);
      else setInView(false);
    };
    attach();
    document.addEventListener("scroll", attach, { capture: true, passive: true });
    const later = requestAnimationFrame(attach);
    return () => {
      document.removeEventListener("scroll", attach, { capture: true });
      cancelAnimationFrame(later);
      seen.disconnect();
    };
  }, [ask, many, groupId]);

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
      <button
        type="button"
        className="pin"
        {...tip(label)}
        aria-label={label}
        onClick={() => void jumpTo(groupId, ask.id)}
      >
        <Icon name="beacon" size={15} />
        <span className="clip">{needs}</span>
        <Icon name="arrow-right" size={14} />
      </button>
    );
  }
  const label = t("header.decisions", { count: waiting.length });
  return (
    <>
      <button
        ref={pin}
        type="button"
        className="pin multiple"
        {...tip(label)}
        aria-label={label}
        aria-expanded={listOpen}
        popoverTarget={listId}
      >
        <Icon name="beacon" size={15} />
        <span className="clip">{needs}</span>
        <b className="pill count">{waiting.length}</b>
        <Icon name="chevron-down" size={14} />
      </button>
      {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- popover handles Escape and arrow-key roving focus across child decision buttons */}
      <div
        ref={list}
        id={listId}
        popover="auto"
        className="decision-list"
        role="group"
        aria-label={t("header.decisionList")}
        onToggle={(e) => setListOpen(e.newState === "open")}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            list.current?.hidePopover();
            pin.current?.focus({ preventScroll: true });
            return;
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
            const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
            if (!buttons.length) return;
            e.preventDefault();
            const cur = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? buttons.length - 1
                  : (cur + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
            buttons[next]?.focus();
          }
        }}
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
            <span className="clip fill">{subjectOf(m)}</span>
            <time dateTime={m.created_at}>{hhmm(m.created_at)}</time>
          </button>
        ))}
      </div>
    </>
  );
}
