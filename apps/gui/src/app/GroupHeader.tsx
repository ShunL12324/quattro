// Group header (Silver 40926a7 workspace.js/hosts.js): group name, remote host pill, project folder
// link (opens Files tab), 待你决定 pin (1-item jump or N-item popover), and ⋯ menu (open project
// folder / copy path / group settings). Also exports PanelToggle (dock edge) and ReaderHeader
// (breadcrumb + back when a main-area reader is open).
import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { arrive } from "../design/motion";
import { inTauri, type Message } from "../lib/api";
import { chatMessageId, jumpToMessage as jumpTo } from "../lib/focus";
import { askPrompt, hhmm, plain } from "../lib/format";
import { reveal } from "../lib/reveal";
import { actions, EMPTY, getState, useStore } from "../lib/store";
import { type Action, Actions } from "../ui/Actions";
import { tip } from "../ui/tooltip";
import { isMac } from "./platform";
import { HostLabel } from "./Rail";

/** Shorten a working directory path to its last two segments for compact display. */
function shortPath(cwd: string) {
  const parts = cwd.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length <= 2) return cwd;
  return `…/${parts.slice(-2).join("/")}`;
}

export function GroupHeader() {
  const { t } = useTranslation("app");
  const group = useStore((s) => s.groups.find((g) => g.id === s.active));
  const host = useStore((s) => (group?.host === undefined ? undefined : s.hosts.find((h) => h.id === group.host)));
  const order = useStore((s) => s.groups.map((g) => g.id).join());
  const id = group?.id;
  const inner = useRef<HTMLDivElement>(null);
  const shown = useRef<number | null>(null);
  // the path was just copied: the folder link shows a check for a moment
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  // A group switch: the heading arrives from the side of the rail the selection came from.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = id ?? null;
    if (before === null || id === undefined || before === id) return;
    const ids = order.split(",").map(Number);
    arrive(inner.current, 0, ids.indexOf(id) < ids.indexOf(before) ? -10 : 10);
  }, [id, order]);

  if (!group) return null;

  const openTab = (tab: "files" | "settings") => {
    if (!getState().panelOpen) actions.togglePanel();
    actions.showTab(tab);
  };

  const menuItems: Action[] = [
    ...(!host && inTauri && group.cwd
      ? [
          {
            id: "open-folder",
            label: t("header.openFolder"),
            icon: "folder",
            key: "O",
            onSelect: () => void reveal(group.cwd),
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
    {
      id: "group-settings",
      label: t("header.groupSettings"),
      icon: "dial",
      key: "S",
      onSelect: () => openTab("settings"),
    },
  ];

  return (
    // the header row is the window's title bar here: it drags the window (its buttons still click)
    <header className="group-head" data-tauri-drag-region="deep">
      <div className="heading-in" ref={inner}>
        <h2 className="clip" title={group.name}>
          {group.name}
        </h2>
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
          <button
            type="button"
            className="folder-link"
            {...tip(copied ? t("header.pathCopied") : group.cwd)}
            onClick={() => openTab("files")}
          >
            <Icon name={copied ? "check" : "folder"} size={15} />
            <span className="clip">{shortPath(group.cwd)}</span>
          </button>
        )}
        <span className="fill" />
        <DecisionPin groupId={group.id} />
        <Actions compact label={t("header.moreActions")} items={menuItems} />
      </div>
    </header>
  );
}

/** Breadcrumb header at the top of the main-area `.reader` plane. */
export function ReaderHeader({
  groupName,
  section,
  onBack,
  tools,
}: {
  groupName: string;
  section: string;
  onBack: () => void;
  tools?: ReactNode;
}) {
  const { t } = useTranslation("app");
  return (
    <header className="group-head reader-head" data-tauri-drag-region="deep">
      <div className="heading-in reader-head-in">
        <button
          type="button"
          className="ib mini"
          aria-label={t("header.backToChat")}
          title={t("header.backToChat")}
          onClick={onBack}
        >
          <Icon name="back" size={17} />
        </button>
        <button type="button" className="reader-crumb clip" onClick={onBack}>
          {groupName}
        </button>
        <span className="reader-sep" aria-hidden="true">
          <Icon name="chevron-right" size={12} />
        </span>
        <span className="reader-section clip">{section}</span>
        <span className="fill" />
        {tools && <div className="reader-tools">{tools}</div>}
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
      title={label}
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
        title={label}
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
        title={label}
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
