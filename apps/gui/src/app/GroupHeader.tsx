// Group header (Silver 40926a7 + #833/#837): group name, remote host pill, project folder
// link (opens Files tab) with disclosure menu (open working folder / copy path), 待你决定 pin
// (1-item jump or N-item popover), and in-chat message find trigger / bar. Also exports PanelToggle.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { animate, arrive } from "../design/motion";
import { chatFind, getChatFind, isFindShortcut, useChatFind } from "../features/chat/chatFind";
import { ChatFindBar } from "../features/chat/ChatFindBar";
import { ThreadLine } from "../features/chat/ThreadLine";
import { inTauri, type Message } from "../lib/api";
import { chatMessageId, jumpToMessage as jumpTo } from "../lib/focus";
import { askPrompt, hhmm, plain } from "../lib/format";
import { openFolder } from "../lib/reveal";
import { actions, EMPTY, getState, useStore } from "../lib/store";
import { mainOf } from "../lib/threads";
import { type Action, Actions } from "../ui/Actions";
import { tip } from "../ui/tooltip";
import { isMac } from "./platform";
import { HostLabel } from "./Rail";
import { ThreadHeading } from "./Threads";

/** Shorten a working directory path to its last two segments for compact display. */
function shortPath(cwd: string) {
  const parts = cwd.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length <= 2) return cwd;
  return `…/${parts.slice(-2).join("/")}`;
}

export function GroupHeader() {
  const { t } = useTranslation(["app", "chat"]);
  const group = useStore((s) => s.groups.find((g) => g.id === s.active));
  const host = useStore((s) => (group?.host === undefined ? undefined : s.hosts.find((h) => h.id === group.host)));
  const view = useStore((s) => s.view);
  const order = useStore((s) => s.groups.map((g) => g.id).join());
  const find = useChatFind();
  const id = group?.id;
  const inner = useRef<HTMLDivElement>(null);
  const shown = useRef<number | null>(null);
  const folderMenuTrigger = useRef<HTMLButtonElement>(null);
  // the path was just copied: the folder link shows a check for a moment
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  // Close find when switching groups or leaving the conversation view.
  useEffect(() => {
    const activeFind = getChatFind().groupId;
    if (activeFind !== null && (activeFind !== id || view !== "chat")) {
      chatFind.close(false, false);
    }
  }, [id, view]);

  // Global Ctrl/⌘F to open in-chat find and Escape to close & return to pre-search scroll position.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (document.querySelector("dialog[open]")) return;
      const st = getState();
      if (st.active === null || st.view !== "chat") return;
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

  // A group switch: the heading arrives from the side of the rail the selection came from. Between
  // threads of one project the folder and tools stay: only the title is new.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = id ?? null;
    if (before === null || id === undefined || before === id) return;
    const groups = getState().groups;
    const sameProject = mainOf(groups, before) === mainOf(groups, id);
    if (sameProject) {
      const title = inner.current?.querySelector("h2");
      animate(
        title,
        [
          { opacity: 0, translate: "0 3px" },
          { opacity: 1, translate: "none" },
        ],
        "fade",
      );
      return;
    }
    const ids = order.split(",").map(Number);
    arrive(inner.current, 0, ids.indexOf(id) < ids.indexOf(before) ? -10 : 10);
  }, [id, order]);

  if (!group) return null;

  const openTab = (tab: "files" | "settings") => {
    if (!getState().panelOpen) actions.togglePanel();
    actions.showTab(tab);
  };

  const folderItems: Action[] = [
    ...(!host && inTauri && group.cwd
      ? [
          {
            id: "open-folder",
            label: t("header.openFolder"),
            icon: "folder-open",
            key: "O",
            onSelect: () => void openFolder(group.cwd),
          },
        ]
      : []),
    ...(group.cwd
      ? [
          {
            id: "copy-path",
            label: t("header.copyPath"),
            icon: "copy",
            key: "C",
            onSelect: () =>
              void navigator.clipboard.writeText(group.cwd).then(
                () => setCopied(true),
                (e: unknown) => actions.fail(t("header.copyFailed", { error: String(e) })),
              ),
          },
        ]
      : []),
  ];

  const findOpen = find.groupId === group.id;
  const findShortcut = isMac ? "Meta+F" : "Control+F";
  const findKeys = `${isMac ? "⌘" : "Ctrl"} F`;

  return (
    // the header row is the window's title bar here: it drags the window (its buttons still click)
    <header className="group-head" data-tauri-drag-region="deep">
      <div className={`heading-in${findOpen ? " finding" : ""}`} ref={inner}>
        <ThreadHeading group={group} />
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
        {group.cwd && (
          <div
            className="folder-actions"
            onContextMenu={(e) => {
              e.preventDefault();
              folderMenuTrigger.current?.click();
            }}
            onKeyDown={(e) => {
              if (e.shiftKey && e.key === "F10") {
                e.preventDefault();
                folderMenuTrigger.current?.click();
              }
            }}
          >
            <button
              type="button"
              className="folder-link"
              aria-label={t("header.viewFolderInFiles")}
              {...tip(copied ? t("header.pathCopied") : group.cwd)}
              onClick={() => openTab("files")}
            >
              <Icon name={copied ? "check" : "folder"} size={15} />
              <span className="clip">{shortPath(group.cwd)}</span>
            </button>
            <Actions
              compact
              icon="chevron-down"
              triggerRef={folderMenuTrigger}
              label={t("header.folderActions")}
              items={folderItems}
            />
          </div>
        )}
        <span className="fill" />
        <DecisionPin groupId={group.id} />
        <button
          type="button"
          className="ib find-trigger"
          aria-label={t("chat:find.label")}
          aria-keyshortcuts={findShortcut}
          {...tip(t("chat:find.triggerTitle", { keys: findKeys }))}
          onClick={(e) => chatFind.open(group.id, e.currentTarget)}
        >
          <Icon name="search" size={18} />
        </button>
        {findOpen && <ChatFindBar groupId={group.id} />}
      </div>
      <ThreadLine key={group.id} groupId={group.id} />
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
            <span className="clip fill">{subjectOf(m)}</span>
            <time dateTime={m.created_at}>{hhmm(m.created_at)}</time>
          </button>
        ))}
      </div>
    </>
  );
}
