// A project's threads: the column beside the conversation that lists them, and the title of the open one
// (where the window has no room for the column, the title opens the same list).
import type { TFunction } from "i18next";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { animate } from "../design/motion";
import { chatFind } from "../features/chat/chatFind";
import { useLastRun } from "../features/runs/format";
import { ApiError, errorText, type Group } from "../lib/api";
import { goTo } from "../lib/focus";
import { fullTime, plain, runError, shortWhen, shownName } from "../lib/format";
import { prepares } from "../lib/prepare";
import { LONG } from "../lib/span";
import { actions, getState, useStore, useTeam } from "../lib/store";
import {
  arrange,
  failedOf,
  projectOf,
  standingOf,
  stateOf,
  threadsOf,
  threadsOn,
  threadTitle,
  toBossOf,
} from "../lib/threads";
import { type Action, Actions, ContextMenu } from "../ui/Actions";
import { confirmAction } from "../ui/confirmAction";
import { anchorFromElement, isContextMenuKey } from "../ui/contextMenu";
import { leaveMenu } from "../ui/leaveMenu";
import { QuietLine } from "../ui/QuietLine";
import { Since } from "../ui/Since";
import { tip } from "../ui/tooltip";
import { NO_THREAD_COLUMN, useMediaQuery } from "../ui/useMediaQuery";
import { FinishedThreads } from "./FinishedThreads";
import { folderActions } from "./folderActions";
import { HeadquartersCard } from "./Headquarters";
import { isMac } from "./platform";

/** What the list is divided into: what needs the boss, and what goes on. What rests is behind a line that unfolds,
 *  what is over behind one that opens its window. */
const GROUPS = [
  ["new", ["new"]],
  ["needs", ["needs", "failed", "blocked", "stopped"]],
  ["busy", ["busy", "waits"]],
  ["still", ["still"]],
  ["done", ["done"]],
] as const;

/** What `thread_unfinished` says is still open in a thread. */
interface Unfinished {
  asks?: { text: string }[];
  cards?: { id: number; title: string }[];
  at_work?: string[];
}

/** Marks a thread as done, after asking when something in it is not. */
async function closeThread(g: Group, t: TFunction<["app", "common"]>) {
  const api = getState().api;
  try {
    await api?.closeThread(g.id, true);
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== "thread_unfinished") throw e;
    const { asks = [], cards = [], at_work = [] } = e.params as Unfinished;
    const list = (items: string[]) => items.join(t("common:listSeparator"));
    const lines = [
      asks.length > 0 && t("threads.unfinished.asks", { list: list(asks.map((a) => plain(a.text))) }),
      cards.length > 0 && t("threads.unfinished.cards", { list: list(cards.map((c) => `#${c.id} ${c.title}`)) }),
      at_work.length > 0 && t("threads.unfinished.atWork", { list: list(at_work) }),
      t("threads.unfinished.then"),
    ].filter((line) => line !== false);
    const sure = await confirmAction({
      title: t("threads.unfinished.title", { thread: threadTitle(g) }),
      body: lines.map((line) => (
        <span key={line} className="confirm-line">
          {line}
        </span>
      )),
      action: t("threads.unfinished.close"),
    });
    if (sure) await api?.closeThread(g.id, true, true);
  }
}

/** What can be done with a thread (main has none of it: it stays, and is called main). */
function useThreadActions(g: Group | undefined, rename: () => void): Action[] {
  const { t } = useTranslation(["app", "common"]);
  const from = useStore((s) => s.groups.find((x) => x.id === g?.origin?.thread)?.id);
  if (!g || g.project === undefined || g.draft) return [];
  const run = (what: Promise<unknown> | undefined) => void what?.catch((e: unknown) => actions.fail(errorText(e)));
  const fork: Action = {
    id: "fork",
    label: t("threads.fork"),
    icon: "branch",
    key: "B",
    onSelect: () => actions.fork(g.id),
  };
  const origin: Action[] =
    from !== undefined
      ? [
          {
            id: "origin",
            label: t("threads.toOrigin"),
            icon: "arrow-right",
            onSelect: () => void goTo(from, g.origin!.message),
          },
        ]
      : [];
  if (g.closed_at)
    return [
      ...origin,
      fork,
      {
        id: "reopen",
        label: t("threads.reopen"),
        icon: "restore",
        onSelect: () => run(getState().api?.closeThread(g.id, false)),
      },
    ];
  return [
    ...origin,
    fork,
    { id: "rename", label: t("threads.rename"), icon: "edit", key: "F2", onSelect: rename },
    { id: "close", label: t("threads.close"), icon: "done", onSelect: () => run(closeThread(g, t)) },
  ];
}

/** `line`: the row's second line, kept under the name while it is changed in the list. */
function RenameThread({
  g,
  line,
  className,
  onDone,
}: {
  g: Group;
  line?: string;
  className?: string;
  onDone: () => void;
}) {
  const { t } = useTranslation("app");
  const [name, setName] = useState(threadTitle(g));
  const left = useRef(false);
  const leave = (save: boolean) => {
    if (left.current) return;
    left.current = true;
    const title = name.trim();
    if (save && title && title !== threadTitle(g))
      void getState()
        .api?.updateGroup(g.id, { title })
        .catch((e: unknown) => actions.fail(errorText(e)));
    onDone();
  };
  return (
    <form
      className={className ? `rename ${className}` : "rename"}
      onSubmit={(e) => {
        e.preventDefault();
        leave(true);
      }}
    >
      <input
        aria-label={t("threads.name")}
        autoFocus
        maxLength={80}
        value={name}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => leave(true)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          leave(false);
        }}
      />
      {line !== undefined && <span className="clip thread-last">{line}</span>}
    </form>
  );
}

export function ThreadList({
  project,
  onPick,
  onFinished,
}: {
  project: number;
  onPick?: () => void;
  /** Opens the window of the finished ones. */
  onFinished: () => void;
}) {
  const { t } = useTranslation("app");
  const groups = useStore((s) => s.groups);
  const seen = useStore((s) => s.seen);
  const active = useStore((s) => s.active);
  const lead = useTeam(useStore((s) => s.active) ?? project).find((m) => m.is_lead)?.name;
  const list = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [restOpen, setRestOpen] = useState(false);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: number; pos: { x: number; y: number }; row: HTMLElement } | null>(null);

  const threads = useMemo(() => threadsOf(groups, project), [groups, project]);
  // the order holds while the pointer is over the list; a thread that came or went changes it at once
  const wanted = useMemo(() => arrange(threads, seen), [threads, seen]);
  const [held, setHeld] = useState(wanted);
  const sameSet = held.length === wanted.length && wanted.every((r) => held.some((h) => h.id === r.id));
  const hold = over && sameSet;
  if (!hold && held !== wanted) setHeld(wanted);
  const rows = hold ? held : wanted;

  // rows glide to a new place, and the headings and "more" of their parts with them
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const row of list.current?.querySelectorAll<HTMLElement>(".thread-row, .line-head, .quiet-line") ?? []) {
      const part = row.closest<HTMLElement>("section")?.dataset.part;
      const key = row.dataset.group ?? `head:${part}`;
      const top = row.offsetTop;
      const was = places.current.get(key);
      next.set(key, top);
      if (was !== undefined && was !== top)
        animate(row, [{ translate: `0 ${was - top}px` }, { translate: "0" }], "shift", "flow");
    }
    places.current = next;
  }, [rows, restOpen]);

  const byId = new Map(threads.map((g) => [g.id, g]));
  // what the boss does to a thread here shows at once: it lets go of the held order
  const menuItems = useThreadActions(menu ? byId.get(menu.id) : undefined, () => setRenaming(menu!.id)).map((a) => ({
    ...a,
    onSelect: () => {
      setOver(false);
      a.onSelect?.();
    },
  }));
  // the list is one Tab stop: the row with the focus, else the open thread, else the first; the
  // arrows move inside it
  const stop = [focused, active].find((id) => rows.some((r) => r.id === id)) ?? rows[0]?.id;
  return (
    <div
      ref={list}
      className="thread-list"
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      onFocus={(e) => {
        const id = Number((e.target as HTMLElement).closest<HTMLElement>(".thread-row")?.dataset.group);
        setFocused(Number.isNaN(id) ? null : id);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(null);
      }}
    >
      {GROUPS.map(([part, parts]) => {
        const here = parts.flatMap((p) => rows.filter((r) => r.part === p));
        if (!here.length) return null;
        const folded = part === "done" || (part === "still" && !restOpen);
        // the open one always shows
        const shown = folded ? here.filter((r) => r.id === active) : here;
        return (
          <section key={part} data-part={part}>
            {part === "done" ? (
              <QuietLine count={here.length} onClick={onFinished}>
                {t("threads.done")}
              </QuietLine>
            ) : part === "still" ? (
              <QuietLine open={restOpen} count={here.length} onClick={() => setRestOpen(!restOpen)}>
                {t("threads.still")}
              </QuietLine>
            ) : (
              part !== "new" && (
                <h3 className="line-head">
                  {t(`threads.${part}`)} <span className="board-count">{here.length}</span>
                </h3>
              )
            )}
            {shown.map((r) => {
              const g = byId.get(r.id)!;
              if (renaming === r.id)
                return (
                  <RenameThread
                    key={r.id}
                    g={g}
                    line={
                      g.last_line
                        ? t("threads.line", {
                            who: g.last_line.who === "boss" ? t("threads.you") : g.last_line.who,
                            text: plain(g.last_line.text),
                          })
                        : ""
                    }
                    onDone={() => {
                      setOver(false);
                      setRenaming(null);
                      requestAnimationFrame(() =>
                        list.current
                          ?.querySelector<HTMLElement>(`.thread-row[data-group="${r.id}"]`)
                          ?.focus({ preventScroll: true }),
                      );
                    }}
                  />
                );
              return (
                <ThreadRow
                  key={r.id}
                  g={g}
                  here={r.id === active}
                  tabStop={r.id === stop}
                  menuOpen={menu?.id === r.id}
                  inset={r.inset}
                  lead={lead}
                  onOpen={() => {
                    onPick?.();
                    void actions.open(r.id);
                  }}
                  onMenu={(pos, row) => setMenu({ id: r.id, pos, row })}
                  onRename={() => !g.draft && !g.closed_at && setRenaming(r.id)}
                />
              );
            })}
          </section>
        );
      })}
      {menu && menuItems.length > 0 && (
        <ContextMenu
          label={t("threads.actions")}
          items={menuItems}
          pos={menu.pos}
          onClose={(refocus) => {
            setMenu(null);
            // a menu closed with Esc gives the focus back to its row
            if (refocus) menu.row.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

/** Moves the focus to the row above or below in the same list, or to its first or last (±Infinity). */
function stepRow(row: HTMLElement, by: number) {
  const pane = row.closest(".thread-pane, .thread-pop");
  const rows = Array.from(pane?.querySelectorAll<HTMLElement>(".thread-row") ?? []);
  const next = Number.isFinite(by) ? rows[rows.indexOf(row) + by] : by < 0 ? rows[0] : rows[rows.length - 1];
  next?.focus();
}

function ThreadRow({
  g,
  here,
  tabStop,
  menuOpen,
  inset,
  lead,
  onOpen,
  onMenu,
  onRename,
}: {
  g: Group;
  here: boolean;
  /** the list's one Tab stop */
  tabStop: boolean;
  /** its menu is open: the row shows which one the menu is for */
  menuOpen: boolean;
  inset: boolean;
  lead?: string;
  onOpen: () => void;
  onMenu: (pos: { x: number; y: number }, row: HTMLElement) => void;
  onRename: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const unread = useStore((s) => (here ? 0 : (s.unread[g.id] ?? 0)));
  const draft = useStore((s) => (here ? "" : (s.drafts[g.id]?.text ?? "").trim()));
  // Keep the source of a split in the preview tooltip.
  const from = useStore((s) => (inset ? undefined : s.groups.find((x) => x.id === g.origin?.thread)));
  const last = g.last_line;
  const count = g.closed_at ? 0 : (g.waiting ?? 0);
  const question = useStore((s) => {
    const asks = count ? s.asks[g.id] : undefined;
    return asks?.[asks.length - 1]?.text;
  });
  const preview =
    count && question
      ? plain(question)
      : last &&
        (count || last.who === lead
          ? plain(last.text)
          : t("threads.line", { who: last.who === "boss" ? t("threads.you") : last.who, text: plain(last.text) }));
  const at = g.closed_at ?? g.last_at;
  // where it stands, in its owner's words
  const work = g.closed_at || g.draft ? undefined : g.work;
  const state = work && stateOf(g);
  const note = count ? undefined : work?.note;
  const seen = useStore((s) => s.seen);
  const toBoss = toBossOf(g, seen);
  const standing = work ? standingOf(g, seen) : undefined;
  const down = standing === "failed" || standing === "stopped" ? standing : undefined;
  const blocked = standing === "blocked" ? t("common:flag.blocked") : undefined;
  const failed = failedOf(g) ?? "";
  const run = useLastRun(g.id, { name: failed, status: "error" }, standing === "failed");
  const error = standing === "failed" && run?.error ? runError(run.error).split("\n")[0] : "";
  // (a helper is named, the owner is who a thread's line is about)
  const why = error && failed !== work?.owner ? t("threads.line", { who: shownName(failed), text: error }) : error;
  const waitsOn = useStore((s) =>
    state === "waits"
      ? work!.waiting_on
          .flatMap((id) => s.groups.find((x) => x.id === id) ?? [])
          .map((x) => threadTitle(x))
          .join(t("common:listSeparator"))
      : "",
  );
  return (
    <button
      type="button"
      data-group={g.id}
      tabIndex={tabStop ? 0 : -1}
      className={`nav-row group-row thread-row${here ? " selected chosen" : ""}${inset ? " inset" : ""}${unread ? " unread" : ""}${menuOpen ? " menu-open" : ""}`}
      aria-current={here ? "page" : undefined}
      {...prepares(() => g.id)}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu({ x: e.clientX, y: e.clientY }, e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (e.key === "F2") {
          e.preventDefault();
          onRename();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
          e.preventDefault();
          stepRow(
            e.currentTarget,
            e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "Home" ? -Infinity : Infinity,
          );
        } else if (isContextMenuKey(e)) {
          e.preventDefault();
          onMenu(anchorFromElement(e.currentTarget), e.currentTarget);
        }
      }}
    >
      <span className="thread-top">
        {g.closed_at && (
          <span className="thread-done-mark" aria-hidden="true">
            <Icon name="check" size={14} />
          </span>
        )}
        <span className="clip fill thread-title" {...tip(threadTitle(g), { clipped: true })}>
          {threadTitle(g)}
        </span>
        {/* (a question just asked, before the daemon counts it: the time of day) */}
        {work && state === work.state ? (
          <Since
            at={work.since}
            long={state === "asks" || toBoss ? LONG.asks : state === "waits" ? LONG.waits : undefined}
            hint={`${blocked ?? t(`threads.state.${toBoss ? "asks" : state}`)} · ${fullTime(work.since)}`}
          />
        ) : (
          at && <time>{shortWhen(at)}</time>
        )}
      </span>
      <span
        className="thread-last"
        data-need={
          draft
            ? undefined
            : down === "failed" || blocked
              ? "failed"
              : count || toBoss || down || state === "stopped"
                ? "ask"
                : undefined
        }
        aria-description={count ? t("rail.waiting", { count }) : toBoss ? t("threads.needs") : undefined}
      >
        <span
          className="clip fill"
          {...(from?.project !== undefined ? tip(t("threads.split", { thread: threadTitle(from) })) : {})}
        >
          {draft
            ? t("threads.line", { who: t("threads.draft"), text: draft })
            : g.closed_at
              ? g.result || t("threads.closed")
              : g.draft
                ? t("threads.notBegun")
                : toBoss
                  ? toBoss.who === work?.owner
                    ? plain(toBoss.text)
                    : t("threads.line", { who: shownName(toBoss.who), text: plain(toBoss.text) })
                  : blocked
                    ? t("threads.line", { who: blocked, text: plain(work!.blocked!) })
                    : down || state === "stopped"
                      ? why || t("threads.stoppedLine")
                      : waitsOn
                        ? t("threads.waitsOn", { threads: waitsOn })
                        : (note && plain(note.text)) || preview || (count ? t("rail.decide") : "")}
        </span>
        {(count > 1 || (count > 0 && draft)) && (
          <span className="thread-call" {...tip(t("rail.waiting", { count }))}>
            {count > 1 ? count : t("rail.decide")}
          </span>
        )}
        {unread > 0 && (
          <span className="thread-new" {...tip(t("rail.unread", { count: unread }))}>
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </span>
    </button>
  );
}

function NewThreadButton({ project, onBeforeOpen }: { project: number; onBeforeOpen?: () => void }) {
  const { t } = useTranslation("app");
  return (
    <button
      type="button"
      className="ib mini"
      aria-label={t("threads.begin")}
      {...tip(t("threads.begin"))}
      onClick={() => {
        onBeforeOpen?.();
        actions.newThread(project);
      }}
    >
      <Icon name="plus" size={16} />
    </button>
  );
}

/** The open project's threads in a column of their own, beside the conversation. */
export function ThreadPane({ project }: { project: number }) {
  const { t } = useTranslation("app");
  const name = useStore((s) => s.groups.find((g) => g.id === project)?.name ?? "");
  // (the column is there too where a project cannot have threads: with its Headquarters and pages)
  const threaded = useStore((s) => threadsOn(s.groups, project));
  const alone = useStore((s) => threadsOn(s.groups, project) && !threadsOf(s.groups, project).length);
  const [looking, setLooking] = useState(false);
  return (
    <aside className="thread-pane" aria-label={t("threads.list", { project: name })}>
      <div className="thread-pane-head" data-tauri-drag-region="deep">
        <h2 className="clip fill" {...tip(name, { clipped: true })}>
          {name}
        </h2>
        {threaded && <NewThreadButton project={project} />}
      </div>
      <HeadquartersCard project={project} />
      <div className="thread-scroll">
        <ThreadList project={project} onFinished={() => setLooking(true)} />
        {alone && (
          <div className="thread-first">
            <p>{t("threads.first")}</p>
            <button type="button" className="btn" onClick={() => actions.newThread(project)}>
              <Icon name="plus" size={14} />
              {t("threads.begin")}
            </button>
          </div>
        )}
      </div>
      {looking && <FinishedThreads project={project} onClose={() => setLooking(false)} />}
    </aside>
  );
}

/** The one button for what else can be done with the open chat (a right-click on its title has the most of
 *  it too). */
export function ChatMenu({ group, onRename }: { group: Group; onRename: () => void }) {
  const { t } = useTranslation("app");
  const [first, ...rest] = useThreadActions(group, onRename);
  const items: Action[] = [
    {
      id: "find",
      label: t("header.find"),
      icon: "search",
      key: isMac ? "⌘F" : "Ctrl F",
      onSelect: () => chatFind.open(group.id),
    },
    ...folderActions(group, t).filter((a) => a.id === "open-folder"),
    ...(first ? [{ ...first, separatorBefore: true }, ...rest] : []),
  ];
  return (
    <span className="head-more">
      <Actions bar label={t("header.more")} items={items} />
    </span>
  );
}

/** The conversation's title. `page`: the name
 *  of a page that takes the conversation's place. `renaming`: its title is a field now. */
export function ThreadHeading({
  group,
  page,
  renaming = false,
  onRenaming,
}: {
  group: Group;
  page?: string;
  renaming?: boolean;
  onRenaming?: (on: boolean) => void;
}) {
  const { t } = useTranslation("app");
  const project = projectOf(group);
  const name = useStore((s) => s.groups.find((g) => g.id === project)?.name ?? "");
  const threaded = useStore((s) => threadsOn(s.groups, project));
  const slim = useMediaQuery(NO_THREAD_COLUMN);
  const [open, setOpen] = useState(false);
  const [looking, setLooking] = useState(false);
  const [headMenu, setHeadMenu] = useState<{ x: number; y: number } | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el || !button.current) return;
    const place = () => {
      if (!button.current) return;
      const r = button.current.getBoundingClientRect();
      el.style.top = `${r.bottom + 6}px`;
      el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`;
      el.style.maxHeight = `${Math.max(120, window.innerHeight - r.bottom - 16)}px`;
    };
    place();
    el.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  const items = useThreadActions(group, () => onRenaming?.(true));
  const main = group.project === undefined;
  const said = page ?? threadTitle(group);
  const back = !main && !page;
  const pick = () => pop.current?.hidePopover();
  const headItems = main ? folderActions(group, t) : items;
  return (
    <>
      {back && (
        <button type="button" className="hq-back" onClick={() => void actions.open(project)}>
          {t("threads.frontDesk")}
          <Icon name="chevron-right" size={14} />
        </button>
      )}
      {renaming ? (
        <RenameThread g={group} className="header-rename" onDone={() => onRenaming?.(false)} />
      ) : (
        <h2
          className={slim ? "thread-heading" : "clip"}
          {...(slim ? {} : tip(said, { clipped: true }))}
          onContextMenu={(e) => {
            if (page || !headItems.length) return;
            e.preventDefault();
            setHeadMenu({ x: e.clientX, y: e.clientY });
          }}
        >
          {slim ? (
            <button
              ref={button}
              type="button"
              popoverTarget="thread-pop"
              aria-expanded={open}
              aria-label={`${name} · ${said}`}
            >
              <span className="clip">{said}</span>
              <Icon name="chevron-down" size={13} />
            </button>
          ) : (
            said
          )}
        </h2>
      )}
      {headMenu && (
        <ContextMenu
          label={main ? t("header.folderActions") : t("threads.actions")}
          items={headItems}
          pos={headMenu}
          onClose={() => setHeadMenu(null)}
        />
      )}
      {slim && (
        <div
          ref={pop}
          id="thread-pop"
          popover="auto"
          tabIndex={-1}
          className="thread-pop"
          aria-label={t("threads.list", { project: name })}
          onBeforeToggle={(e) => {
            if (e.newState === "closed") leaveMenu(e.currentTarget);
          }}
          onToggle={(e) => setOpen(e.newState === "open")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              pick();
              button.current?.focus({ preventScroll: true });
              return;
            }
            if (
              e.target === pop.current &&
              (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End")
            ) {
              const rows = Array.from(pop.current?.querySelectorAll<HTMLElement>(".hq-card, .thread-row") ?? []);
              if (!rows.length) return;
              e.preventDefault();
              const target = e.key === "ArrowUp" || e.key === "End" ? rows[rows.length - 1] : rows[0];
              target?.focus();
            }
          }}
        >
          {open && (
            <>
              <div className="thread-pop-head">
                <span className="clip fill">{name}</span>
                {threaded && <NewThreadButton project={project} onBeforeOpen={pick} />}
              </div>
              <HeadquartersCard project={project} onPick={pick} />
              <ThreadList
                project={project}
                onPick={pick}
                onFinished={() => {
                  // (a window closes the list it was opened from)
                  pick();
                  setLooking(true);
                }}
              />
            </>
          )}
        </div>
      )}
      {looking && <FinishedThreads project={project} onClose={() => setLooking(false)} />}
    </>
  );
}
