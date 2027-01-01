// A project's threads: the column beside the conversation that lists them, and the title of the open one
// (where the window has no room for the column, the title opens the same list).
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { animate } from "../design/motion";
import { chatFind } from "../features/chat/chatFind";
import { type Group } from "../lib/api";
import { isMac } from "../lib/platform";
import { actions, lastReadOf, useStore, useTeam } from "../lib/store";
import {
  arrange,
  lastWords,
  PARTS,
  type Placed,
  projectOf,
  sameThreads,
  threadsOf,
  threadsOn,
  threadTitle,
} from "../lib/threads";
import { type Action, Actions, ContextMenu } from "../ui/Actions";
import { leaveMenu } from "../ui/leaveMenu";
import { QuietLine } from "../ui/QuietLine";
import { tip } from "../ui/tooltip";
import { NO_THREAD_COLUMN, useMediaQuery } from "../ui/useMediaQuery";
import { FinishedThreads } from "./FinishedThreads";
import { folderActions } from "./folderActions";
import { HeadquartersCard } from "./Headquarters";
import { ProjectPlaces } from "./ProjectPlaces";
import { useThreadActions } from "./threadActions";
import { RenameThread, ThreadRow } from "./ThreadRow";

/** Animates thread rows and section headings when their order changes. */
function useRowGlide(list: RefObject<HTMLDivElement | null>, rows: Placed[]) {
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
  }, [list, rows]);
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
  const active = useStore((s) => s.active);
  const read = useStore(lastReadOf);
  const stay = useStore((s) => s.stay);
  const lead = useTeam(useStore((s) => s.active) ?? project).find((m) => m.is_lead)?.name;
  const list = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: number; pos: { x: number; y: number }; row: HTMLElement } | null>(null);

  const threads = useMemo(() => threadsOf(groups, project), [groups, project]);
  // the order holds while the pointer is over the list; a thread that came, went, closed or opened changes it at once
  const [held, setHeld] = useState<Placed[]>([]);
  const wanted = useMemo(() => arrange(threads, read, stay), [threads, read, stay]);
  const hold = over && sameThreads(held, wanted);
  if (!hold && held !== wanted) setHeld(wanted);
  const rows = hold ? held : wanted;

  useRowGlide(list, rows);

  // a row says what is asked: the questions of threads nobody has opened yet are read for it
  const connected = useStore((s) => s.connected);
  const unasked = useStore((s) =>
    threads
      .filter((g) => g.waiting && !g.closed_at && !s.asks[g.id])
      .map((g) => g.id)
      .join(),
  );
  useEffect(() => {
    if (unasked && connected !== false) void actions.loadAsks(unasked.split(",").map(Number));
  }, [unasked, connected]);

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
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(null);
      }}
    >
      {PARTS.map((part) => {
        const here = rows.filter((r) => r.part === part);
        if (!here.length) return null;
        // the open one always shows
        const shown = part === "closed" ? here.filter((r) => r.id === active) : here;
        return (
          <section key={part} data-part={part}>
            {part === "closed" ? (
              <QuietLine count={here.length} onClick={onFinished}>
                {t("threads.closed")}
              </QuietLine>
            ) : (
              <h3 className="line-head">{t(`threads.parts.${part}`)}</h3>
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
                            text: lastWords(g.last_line),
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
                  part={r.part}
                  here={r.id === active}
                  tabStop={r.id === stop}
                  menuOpen={menu?.id === r.id}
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
      <ProjectPlaces />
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
 *  it too). When search is the only item, open it directly from the magnifier instead of a one-item menu. */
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
  if (items.length === 1) {
    const keys = isMac ? "⌘ + F" : "Ctrl + F";
    return (
      <span className="head-more">
        <button
          type="button"
          className="ib"
          aria-label={t("header.find")}
          aria-keyshortcuts={isMac ? "Meta+F" : "Control+F"}
          {...tip(t("header.findKeys", { keys }))}
          onClick={() => chatFind.open(group.id)}
        >
          <Icon name="search" size={18} />
        </button>
      </span>
    );
  }
  return (
    <span className="head-more">
      <Actions bar label={t("header.more")} items={items} />
    </span>
  );
}

/** Narrow-window thread switcher popover anchored under the conversation heading. */
function ThreadPopover({
  pop,
  button,
  open,
  project,
  name,
  threaded,
  onToggle,
  onPick,
  onFinished,
}: {
  pop: RefObject<HTMLDivElement | null>;
  button: RefObject<HTMLButtonElement | null>;
  open: boolean;
  project: number;
  name: string;
  threaded: boolean;
  onToggle: (open: boolean) => void;
  onPick: () => void;
  onFinished: () => void;
}) {
  const { t } = useTranslation("app");
  return (
    // eslint-disable-next-line jsx-a11y-x/no-static-element-interactions -- popover container handles Escape and arrow-key navigation for its child thread buttons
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
      onToggle={(e) => onToggle(e.newState === "open")}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return;
        if (e.key === "Escape") {
          e.preventDefault();
          onPick();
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
            {threaded && <NewThreadButton project={project} onBeforeOpen={onPick} />}
          </div>
          <ProjectPlaces onPick={onPick} />
          <HeadquartersCard project={project} onPick={onPick} />
          <ThreadList
            project={project}
            onPick={onPick}
            onFinished={() => {
              // (a window closes the list it was opened from)
              onPick();
              onFinished();
            }}
          />
        </>
      )}
    </div>
  );
}

/** The conversation's title. `renaming`: it is a field now. */
export function ThreadHeading({
  group,
  renaming = false,
  onRenaming,
}: {
  group: Group;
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
      // (below the heading's second line too, not across it)
      const bottom = Math.max(r.bottom, button.current.closest(".heading-words")?.getBoundingClientRect().bottom ?? 0);
      el.style.top = `${bottom + 6}px`;
      el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`;
      el.style.maxHeight = `${Math.max(120, window.innerHeight - bottom - 16)}px`;
    };
    place();
    el.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  const items = useThreadActions(group, () => onRenaming?.(true));
  const main = group.project === undefined;
  const said = threadTitle(group);
  const pick = () => pop.current?.hidePopover();
  const headItems = main ? folderActions(group, t) : items;
  return (
    <>
      {renaming ? (
        <RenameThread g={group} className="header-rename" onDone={() => onRenaming?.(false)} />
      ) : (
        <h2
          className={slim ? "conversation-title thread-heading" : "conversation-title clip"}
          {...(slim ? {} : tip(said, { clipped: true }))}
          onContextMenu={(e) => {
            if (!headItems.length) return;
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
        <ThreadPopover
          pop={pop}
          button={button}
          open={open}
          project={project}
          name={name}
          threaded={threaded}
          onToggle={setOpen}
          onPick={pick}
          onFinished={() => setLooking(true)}
        />
      )}
      {looking && <FinishedThreads project={project} onClose={() => setLooking(false)} />}
    </>
  );
}
