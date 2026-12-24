// A project's threads: the column beside the conversation that lists them, and the title of the open one
// (where the window has no room for the column, the title opens the same list).
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../design";
import { useForms } from "../design/helpers";
import { animate } from "../design/motion";
import type { Group, Member } from "../lib/api";
import { plain, shortWhen } from "../lib/format";
import { actions, EMPTY, useStore } from "../lib/store";
import { arrange, PARTS, projectOf, several, threadsOf, threadTitle } from "../lib/threads";
import { tip } from "../ui/tooltip";
import { NO_THREAD_COLUMN, useMediaQuery } from "../ui/useMediaQuery";

/** Finished threads shown before the rest is asked for. */
const DONE_SHOWN = 5;

export function ThreadList({
  project,
  find = "",
  onPick,
}: {
  project: number;
  /** Only the threads whose title, result or last line has this. */
  find?: string;
  onPick?: () => void;
}) {
  const { t } = useTranslation("app");
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const members = useStore((s) => s.members[active ?? project] ?? EMPTY) as Member[];
  const forms = useForms(members);
  const list = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [allDone, setAllDone] = useState(false);

  const threads = useMemo(
    () => [...groups.filter((g) => g.id === project), ...threadsOf(groups, project)],
    [groups, project],
  );
  // the order holds while the pointer is over the list; a thread that came or went changes it at once
  const wanted = useMemo(() => arrange(threads), [threads]);
  const [held, setHeld] = useState(wanted);
  const sameSet = held.length === wanted.length && wanted.every((r) => held.some((h) => h.id === r.id));
  const hold = over && sameSet;
  if (!hold && held !== wanted) setHeld(wanted);
  const rows = hold ? held : wanted;

  // rows glide to a new place
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const row of list.current?.querySelectorAll<HTMLElement>(".thread-row") ?? []) {
      const key = row.dataset.group!;
      const top = row.offsetTop;
      const was = places.current.get(key);
      next.set(key, top);
      if (was !== undefined && was !== top)
        animate(row, [{ translate: `0 ${was - top}px` }, { translate: "0" }], "shift", "flow");
    }
    places.current = next;
  }, [rows, allDone, find]);

  const byId = new Map(threads.map((g) => [g.id, g]));
  const words = find.trim().toLowerCase();
  const listed = words
    ? rows.filter((r) => {
        const g = byId.get(r.id);
        return g && [threadTitle(g), g.result, g.last_line?.text].some((x) => x?.toLowerCase().includes(words));
      })
    : rows;
  return (
    <div ref={list} className="thread-list" onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
      {PARTS.map((part) => {
        const here = listed.filter((r) => r.part === part);
        if (!here.length) return null;
        const cut = part === "done" && !words && !allDone ? DONE_SHOWN : here.length;
        // the open one is never among those left out
        const shown = here.filter((r, i) => i < cut || r.id === active);
        return (
          <section key={part} data-part={part}>
            {part !== "main" && (
              <h3>
                {t(`threads.${part}`)} <span>{here.length}</span>
              </h3>
            )}
            {shown.map((r) => (
              <ThreadRow
                key={r.id}
                g={byId.get(r.id)!}
                here={r.id === active}
                inset={r.inset}
                forms={forms}
                onOpen={() => {
                  onPick?.();
                  void actions.open(r.id);
                }}
              />
            ))}
            {here.length > shown.length && (
              <button type="button" className="nav-row thread-more" onClick={() => setAllDone(true)}>
                {t("threads.more", { count: here.length - shown.length })}
              </button>
            )}
          </section>
        );
      })}
      {words && !listed.length && <p className="thread-none">{t("threads.none", { words: find.trim() })}</p>}
    </div>
  );
}

/** How many of those at work a row shows. */
const FACES = 3;

function ThreadRow({
  g,
  here,
  inset,
  forms,
  onOpen,
}: {
  g: Group;
  here: boolean;
  inset: boolean;
  forms: Record<string, string>;
  onOpen: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const unread = useStore((s) => (here ? 0 : (s.unread[g.id] ?? 0)));
  const draft = useStore((s) => (here ? "" : (s.drafts[g.id]?.text ?? "").trim()));
  // split off another thread than main, which is not right above it: a mark says so
  const from = useStore((s) => (inset ? undefined : s.groups.find((x) => x.id === g.origin?.thread)));
  const last = g.last_line;
  const at = g.closed_at ?? g.last_at;
  const names = (list: string[]) => list.join(t("common:listSeparator"));
  const busy = g.closed_at ? [] : (g.at_work ?? []);
  const waiting = g.closed_at ? [] : (g.waited_for ?? []);
  const who = [
    busy.length > 0 && t("threads.atWork", { names: names(busy) }),
    waiting.length > 0 && t("threads.waitedFor", { names: names(waiting) }),
  ].filter(Boolean);
  return (
    <button
      type="button"
      data-group={g.id}
      className={`nav-row group-row thread-row${here ? " selected chosen" : ""}${inset ? " inset" : ""}${unread ? " unread" : ""}`}
      aria-current={here ? "page" : undefined}
      onClick={onOpen}
    >
      <span className="thread-top">
        <span className="clip fill thread-title" {...tip(threadTitle(g), { clipped: true })}>
          {threadTitle(g)}
        </span>
        {at && <time>{shortWhen(at)}</time>}
      </span>
      <span className="thread-last">
        <span className="clip fill">
          {draft ? (
            <>
              <em>[{t("threads.draft")}]</em> {draft}
            </>
          ) : g.closed_at ? (
            g.result || t("threads.closed")
          ) : (
            last &&
            t("threads.line", { who: last.who === "boss" ? t("threads.you") : last.who, text: plain(last.text) })
          )}
        </span>
        {from && from.project !== undefined && (
          <span className="thread-split" {...tip(t("threads.split", { thread: threadTitle(from) }))}>
            <Icon name="branch" size={12} />
          </span>
        )}
        {who.length > 0 && (
          <span className="thread-faces" {...tip(who.join(" · "))}>
            {[...busy, ...waiting].slice(0, FACES).map((n) => (
              <Avatar key={n} form={forms[n]} seed={n} size="sm" working={busy.includes(n)} />
            ))}
          </span>
        )}
        {!!g.waiting && !g.closed_at && (
          <span className="pill need" {...tip(t("rail.waiting", { count: g.waiting }))}>
            <Icon name="beacon" size={12} />
            {t("rail.decide")}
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

/** The open project's threads in a column of their own, beside the conversation. */
export function ThreadPane({ project }: { project: number }) {
  const { t } = useTranslation("app");
  const name = useStore((s) => s.groups.find((g) => g.id === project)?.name ?? "");
  const [find, setFind] = useState("");
  const list = useRef<HTMLDivElement>(null);
  return (
    <aside className="thread-pane" aria-label={t("threads.list", { project: name })}>
      <div className="thread-pane-head" data-tauri-drag-region="deep">
        <h2 className="clip fill" {...tip(name, { clipped: true })}>
          {name}
        </h2>
      </div>
      <label className="thread-find">
        <Icon name="search" size={15} />
        <input
          type="text"
          value={find}
          placeholder={t("threads.find")}
          aria-label={t("threads.find")}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape" && find) {
              e.preventDefault();
              setFind("");
            }
            if (e.key === "Enter" && find.trim()) list.current?.querySelector<HTMLElement>(".thread-row")?.click();
          }}
        />
        {find && (
          <button
            type="button"
            className="tool mini"
            aria-label={t("threads.clear")}
            {...tip(t("threads.clear"))}
            onClick={() => setFind("")}
          >
            <Icon name="close" size={13} />
          </button>
        )}
      </label>
      <div className="thread-scroll" ref={list}>
        <ThreadList project={project} find={find} />
      </div>
    </aside>
  );
}

/** The conversation's title: the group's name, or the open thread's in a project with several. */
export function ThreadHeading({ group }: { group: Group }) {
  const { t } = useTranslation("app");
  const project = projectOf(group);
  const name = useStore((s) => s.groups.find((g) => g.id === project)?.name ?? "");
  const threaded = useStore((s) => several(s.groups, group.id));
  const slim = useMediaQuery(NO_THREAD_COLUMN);
  const [open, setOpen] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el || !button.current) return;
    const r = button.current.getBoundingClientRect();
    el.style.top = `${r.bottom + 6}px`;
    el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`;
    el.style.maxHeight = `${window.innerHeight - r.bottom - 16}px`;
  }, [open]);
  const title = threaded ? threadTitle(group) : group.name;
  if (!threaded || !slim)
    return (
      <h2 className="clip" {...tip(title, { clipped: true })}>
        {title}
      </h2>
    );
  return (
    <>
      <h2 className="thread-heading">
        <button ref={button} type="button" popoverTarget="thread-pop" aria-label={`${name} · ${title}`}>
          <span className="thread-project">{name}</span>
          <span className="clip">{title}</span>
          <Icon name="chevron-down" size={13} />
        </button>
      </h2>
      <div
        ref={pop}
        id="thread-pop"
        popover="auto"
        className="thread-pop"
        aria-label={t("threads.list", { project: name })}
        onToggle={(e) => setOpen(e.newState === "open")}
      >
        {open && <ThreadList project={project} onPick={() => pop.current?.hidePopover()} />}
      </div>
    </>
  );
}
