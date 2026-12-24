// Search (Ctrl/⌘ K; 「银雕」 search-dialog): a command palette with category tabs (all, groups,
// members, tasks, messages, library via GET /library/search), matched text highlights, and key
// hints at the bottom. Arrow keys move through every visible row and Enter opens one.
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, GroupMark, Icon } from "../design";
import { useForms } from "../design/helpers";
import type { LibraryDoc, LibrarySearchHit, Message } from "../lib/api";
import { goTo } from "../lib/focus";
import { plain, shortWhen, shownName } from "../lib/format";
import { actions, EMPTY, getState, groupChanges, threadToOpen, useStore } from "../lib/store";
import { mainOf, projectOf, several, threadsOf, threadsOn, threadTitle } from "../lib/threads";
import { DialogLayer } from "../ui/Dialog";
import { Key } from "../ui/Key";
import { KindIcon } from "../ui/KindIcon";
import { useScrollEdges } from "../ui/scrollEdges";

type Category = "all" | "groups" | "members" | "tasks" | "messages" | "library";
type Item = { key: string; icon: ReactNode; label: string; detail?: string; badge: string; run: () => void };
/** A message and the chat it is in (the open group, or another thread of its project). */
type Said = { chat: number; m: Message };
type Section = { key: Exclude<Category, "all">; title: string; items: Item[] };

const CATEGORIES: Category[] = ["all", "groups", "members", "tasks", "messages", "library"];
/** Messages listed before anything is typed, and at most while searching. */
const RECENT = 20;
const FOUND = 50;
/** How long typing pauses before the whole history and library are searched (ms). */
const SETTLE = 150;

let measure: CanvasRenderingContext2D | null = null;
/** The drawn width of one line of text in a CSS font. */
function textWidth(text: string, font: string) {
  measure ??= document.createElement("canvas").getContext("2d");
  if (!measure) return 0;
  measure.font = font;
  return measure.measureText(text).width;
}

/** `text` with every occurrence of `term` (lower case) marked. `side` > 0: the text before the
 *  first hit is cut to its start and end, so a hit beyond the ellipsis still shows. */
function Marked({ text, term, side = 0 }: { text: string; term: string; side?: number }) {
  const lower = text.toLowerCase();
  if (!term || !lower.includes(term)) return text;
  const parts: ReactNode[] = [];
  let start = 0;
  for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, start)) {
    let before = text.slice(start, at);
    if (start === 0 && side > 0) {
      const chars = Array.from(before);
      if (chars.length > side * 2) before = `${chars.slice(0, side).join("").trimEnd()}…${chars.slice(-side).join("")}`;
    }
    parts.push(before, <mark key={at}>{text.slice(at, at + term.length)}</mark>);
    start = at + term.length;
  }
  parts.push(text.slice(start));
  return parts;
}

/** Rows drawn as it opens or the search changes; more as one comes near their end (a project has a
 *  thousand tasks, and each key press and each row pointed at drew them all). */
const ROWS = 60;

export function Palette({ onClose, onNew }: { onClose: () => void; onNew: () => void }) {
  const { t } = useTranslation(["app", "common"]);
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const hasChanges = useStore((s) => !!groupChanges(s, s.active)?.roots.length);
  const members = useStore((s) => (s.active !== null ? (s.members[s.active] ?? EMPTY) : EMPTY));
  const cards = useStore((s) => (s.active !== null ? (s.cards[s.active] ?? EMPTY) : EMPTY));
  const messages = useStore((s) => (s.active !== null ? (s.messages[s.active] ?? EMPTY) : EMPTY));
  const forms = useForms(members);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<Category>("all");
  const [sel, setSel] = useState(0);
  const [drawn, setDrawn] = useState(ROWS);
  const list = useRef<HTMLDivElement>(null);
  useScrollEdges(list);
  const term = q.trim().toLowerCase();

  // The whole history's matches and library hits, from the daemon. Kept with the words and group
  // they answer, so a late answer to older words shows nothing.
  const api = useStore((s) => s.api);
  const [found, setFound] = useState<{ term: string; group: number; list: Said[] } | null>(null);
  const [libDocs, setLibDocs] = useState<{ group: number; list: LibraryDoc[] } | null>(null);
  const [libFound, setLibFound] = useState<{ term: string; group: number; list: LibrarySearchHit[] } | null>(null);

  useEffect(() => {
    if (active === null || !api) return;
    let stale = false;
    api.library(active).then(
      (list) => {
        if (!stale) setLibDocs({ group: active, list });
      },
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [active, api]);

  useEffect(() => {
    if (!term || active === null || !api) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      // all of the project's threads: where a thing was said is what one forgets
      const { groups } = getState();
      const project = mainOf(groups, active);
      const chats = [project, ...threadsOf(groups, project).flatMap((g) => (g.draft ? [] : [g.id]))];
      const read = async (chat: number) =>
        (await api.messages(chat, { q: term, limit: FOUND }).catch(() => [])).map((m) => ({ chat, m }));
      void Promise.all(chats.map(read)).then((lists) => {
        if (!stale) setFound({ term, group: active, list: lists.flat() });
      });
      api.librarySearch(active, term).then(
        (list) => {
          if (!stale) setLibFound({ term, group: active, list });
        },
        () => {},
      );
    }, SETTLE);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [term, active, api]);

  const sections = useMemo(() => {
    const kind = {
      group: t("palette.kind.group"),
      member: t("palette.kind.member"),
      library: t("palette.kind.library"),
      panel: t("palette.kind.panel"),
      settings: t("palette.kind.settings"),
      command: t("palette.kind.command"),
    };
    const icon = (name: string) => <Icon name={name} size={18} />;
    const go: Item[] = [
      ...groups
        .filter((g) => g.project === undefined)
        .map((g) => ({
          key: `g${g.id}`,
          icon: <GroupMark id={g.id} />,
          label: g.name,
          detail: groups.some((x) => x.id === active && projectOf(x) === g.id) ? t("palette.currentGroup") : undefined,
          badge: kind.group,
          run: () => actions.open(threadToOpen(g.id)),
        })),
      { key: "new", icon: icon("plus"), label: t("newGroup.title"), badge: kind.command, run: onNew },
      {
        key: "settings",
        icon: icon("dial"),
        label: t("palette.settings"),
        badge: kind.settings,
        run: () => actions.appSettings(true),
      },
      ...(active !== null
        ? [
            {
              key: "chat",
              icon: icon("chat"),
              label: t("palette.chat"),
              badge: kind.command,
              run: () => actions.setView("chat"),
            },
            {
              key: "tasks",
              icon: icon("tasks"),
              label: t("palette.tasks"),
              badge: kind.panel,
              run: () => actions.showTab("tasks"),
            },
            ...(hasChanges
              ? [
                  {
                    key: "changes",
                    icon: icon("diff"),
                    label: t("palette.changes"),
                    badge: kind.panel,
                    run: () => actions.showChanges(),
                  },
                  {
                    key: "commits",
                    icon: icon("commit"),
                    label: t("palette.commits"),
                    badge: kind.panel,
                    run: () => actions.showTab("graph"),
                  },
                ]
              : []),
            {
              key: "files",
              icon: icon("folder"),
              label: t("palette.files"),
              badge: kind.panel,
              run: () => actions.showTab("files"),
            },
            {
              key: "library",
              icon: icon("library"),
              label: t("palette.library"),
              badge: kind.panel,
              run: () => actions.showTab("library"),
            },
            {
              key: "set",
              icon: icon("dial"),
              label: t("palette.groupSettings"),
              badge: kind.settings,
              run: () => actions.openSettings(),
            },
          ]
        : []),
    ];
    // threads by their title, once there are words to find them by (they have a column of their own)
    const threads: Item[] = groups
      .filter((g) => term && !g.draft && g.project !== undefined && threadsOn(groups, g.id))
      .filter((g) => threadTitle(g).toLowerCase().includes(term))
      .map((g) => ({
        key: `g${g.id}`,
        icon: <GroupMark id={projectOf(g)} />,
        label: threadTitle(g),
        detail: groups.find((x) => x.id === g.project)?.name,
        badge: t("palette.kind.thread"),
        run: () => actions.open(g.id),
      }));
    const people: Item[] = members.map((m) => ({
      key: `m${m.id}`,
      icon: <Avatar form={forms[m.name]} seed={m.name} size="sm" />,
      label: shownName(m.name),
      detail: m.title || (m.is_lead ? undefined : m.role),
      badge: m.is_lead ? t("common:role.lead") : kind.member,
      run: () => actions.setView("member", m.name),
    }));
    const tasks: Item[] = cards.map((c) => ({
      key: `c${c.id}`,
      icon: icon("tasks"),
      label: `#${c.id} ${c.title}`,
      detail: c.assignee || undefined,
      badge: t(`common:stage.${c.status}`),
      run: () => actions.openCard(c.id),
    }));
    const docs: Item[] = [];
    const docLimit = term ? FOUND : RECENT;
    if (active !== null) {
      if (term && libFound?.term === term && libFound.group === active) {
        for (const h of libFound.list) {
          if (docs.length >= docLimit) break;
          docs.push({
            key: `l:${h.doc.name}`,
            icon: <KindIcon name={h.doc.name} size={18} />,
            label: h.doc.name,
            detail: h.lines[0]?.[1] || h.doc.summary || undefined,
            badge: kind.library,
            run: () => actions.openLibrary(h.doc.name),
          });
        }
      } else if (libDocs?.group === active) {
        for (const d of libDocs.list) {
          if (docs.length >= docLimit) break;
          if (term && !d.name.toLowerCase().includes(term) && !d.summary.toLowerCase().includes(term)) continue;
          docs.push({
            key: `l:${d.name}`,
            icon: <KindIcon name={d.name} size={18} />,
            label: d.name,
            detail: d.summary || undefined,
            badge: kind.library,
            run: () => actions.openLibrary(d.name),
          });
        }
      }
    }
    const said: Item[] = [];
    const titleOf = (chat: number) => {
      const g = groups.find((x) => x.id === chat);
      return g && threadTitle(g);
    };
    if (active !== null) {
      // newest first: what the chat has loaded, and while searching what the daemon found further back
      const far = term && found?.term === term && found.group === active ? found.list : EMPTY;
      const here = messages.map((m) => ({ chat: active, m }));
      const pool = far.length ? [...new Map([...far, ...here].map((x) => [x.m.id, x])).values()] : here;
      if (far.length) pool.sort((a, b) => a.m.id - b.m.id);
      const many = several(groups, active);
      for (let i = pool.length - 1; i >= 0 && said.length < (term ? FOUND : RECENT); i--) {
        const { chat, m } = pool[i];
        if (m.kind === "system" || m.kind === "aside") continue;
        const label = plain(m.text).replace(/\s+/g, " ").trim();
        if (!label) continue;
        if (term && !label.toLowerCase().includes(term) && !m.sender.toLowerCase().includes(term)) continue;
        said.push({
          key: `t${m.id}`,
          icon: icon("chat"),
          label,
          detail: [
            m.sender === "boss" ? t("common:role.you") : m.sender,
            shortWhen(m.created_at),
            many && titleOf(chat),
          ]
            .filter(Boolean)
            .join(" · "),
          badge: t("palette.section.messages"),
          run: () => {
            actions.setView("chat");
            void goTo(chat, m.id);
          },
        });
      }
    }
    const hit = (i: Item) =>
      !term ||
      i.label.toLowerCase().includes(term) ||
      (i.detail?.toLowerCase().includes(term) ?? false) ||
      i.badge.toLowerCase().includes(term);
    const allSections: Section[] = [
      { key: "groups", title: t("palette.section.go"), items: [...threads, ...go.filter(hit)] },
      { key: "members", title: t("palette.section.members"), items: people.filter(hit) },
      { key: "tasks", title: t("palette.section.tasks"), items: tasks.filter(hit) },
      { key: "messages", title: t("palette.section.messages"), items: said },
      { key: "library", title: t("palette.section.library"), items: docs },
    ];
    return allSections.filter((s) => (cat === "all" || s.key === cat) && s.items.length);
  }, [term, cat, groups, members, forms, cards, messages, found, libDocs, libFound, active, hasChanges, onNew, t]);

  const items = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const idx = items.length ? Math.min(sel, items.length - 1) : 0;

  // A hit past a long title's ellipsis keeps the title's start and the hit: the labels' width and
  // font are read from the drawn list, then each title is measured against them.
  const [box, setBox] = useState<{ width: number; font: string; em: number } | null>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const sizes = new ResizeObserver(() => {
      const label = el.querySelector<HTMLElement>(".palette-entry > .palette-label");
      if (!label) return;
      const style = getComputedStyle(label);
      setBox((b) =>
        b?.width === label.clientWidth
          ? b
          : {
              width: label.clientWidth,
              font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
              em: parseFloat(style.fontSize),
            },
      );
    });
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  // How many characters to keep on each side of the cut before the first hit (0: no cut). The hit
  // and a little after it (about two characters and the ellipsis) must fit, so the cut is measured.
  const side = (label: string) => {
    const at = label.toLowerCase().indexOf(term);
    if (!term || at < 0 || !box) return 0;
    const hit = label.slice(at, at + term.length);
    const room = box.width - 2 * box.em;
    if (textWidth(label.slice(0, at) + hit, box.font) <= room) return 0;
    const before = Array.from(label.slice(0, at));
    for (let keep = Math.min(26, Math.ceil(before.length / 2) - 1); keep > 1; keep--) {
      const cut = `${before.slice(0, keep).join("").trimEnd()}…${before.slice(-keep).join("")}`;
      if (textWidth(cut + hit, box.font) <= room) return keep;
    }
    return 1;
  };

  // the row picked with the keyboard stays in view; a new search or category starts at the top. Not
  // as it opens: the first row is in view, and measuring then costs a layout of the whole page.
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!opened.current) {
      opened.current = true;
      return;
    }
    list.current?.querySelectorAll<HTMLElement>(".palette-entry")[idx]?.scrollIntoView({ block: "nearest" });
  }, [idx, items.length]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [term, cat]);

  const run = (i: number) => {
    const it = items[i];
    if (it) {
      onClose();
      void it.run();
    }
  };
  const limit = Math.max(drawn, idx + ROWS / 2);
  let left = limit;
  const shown = sections.flatMap((s) => {
    const some = s.items.slice(0, left);
    left -= some.length;
    return some.length ? [{ ...s, items: some }] : [];
  });
  let row = -1;
  return (
    <DialogLayer title={t("rail.search")} onClose={onClose}>
      <div className="sheet-dialog" data-dialog="palette">
        <div className="palette-search">
          <Icon name="search" size={20} />
          <input
            value={q}
            placeholder={t("palette.placeholder")}
            aria-label={t("rail.search")}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[idx] ? `palette-${items[idx].key}` : undefined}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
              setDrawn(ROWS);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (!items.length) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel(Math.min(idx + 1, items.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel(Math.max(idx - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(idx);
              }
            }}
          />
          <Key k="Esc" />
        </div>
        <div className="palette-categories" role="group" aria-label={t("palette.categories.label")}>
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={cat === c}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setCat(c);
                setSel(0);
                setDrawn(ROWS);
              }}
            >
              {t(`palette.categories.${c}`)}
            </button>
          ))}
        </div>
        <div
          id="palette-list"
          className="palette-results stack"
          role="listbox"
          aria-label={t("palette.results")}
          ref={list}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (limit < items.length && el.scrollHeight - el.scrollTop < 3 * el.clientHeight) setDrawn(2 * limit);
          }}
        >
          {shown.map((s) => (
            <div key={s.key} className="palette-group" role="group" aria-label={s.title}>
              {cat === "all" && <h3 aria-hidden>{s.title}</h3>}
              {s.items.map((it) => {
                const i = ++row;
                return (
                  <button
                    key={it.key}
                    id={`palette-${it.key}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === idx}
                    aria-label={it.detail ? `${it.label} · ${it.detail} · ${it.badge}` : `${it.label} · ${it.badge}`}
                    className="line palette-entry"
                    onMouseMove={() => i !== idx && setSel(i)}
                    onClick={() => run(i)}
                  >
                    <span className="palette-mark">{it.icon}</span>
                    <span className="palette-label clip fill">
                      <Marked text={it.label} term={term} side={side(it.label)} />
                    </span>
                    {it.detail && (
                      <small className="result-detail">
                        <Marked text={it.detail} term={term} />
                      </small>
                    )}
                    <span className="badge">{it.badge}</span>
                  </button>
                );
              })}
            </div>
          ))}
          {!items.length && (
            <small className="center" role="status">
              {t("palette.noMatch")}
            </small>
          )}
        </div>
        <div className="palette-keys line">
          <Key k="↑" />
          <Key k="↓" />
          {t("palette.keys.select")} <Key k="↵" />
          {t("palette.keys.open")}
          <span className="fill" />
          <Key k="Esc" />
          {t("palette.keys.close")}
        </div>
      </div>
    </DialogLayer>
  );
}
