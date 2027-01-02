// Search (Ctrl/⌘ K; 「银雕」 search-dialog): a command palette with category tabs (all, groups,
// members, tasks, messages, library via GET /library/search), matched text highlights, and key
// hints at the bottom. Arrow keys move through every visible row and Enter opens one.
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import type { Api, LibraryDoc, LibrarySearchHit } from "../lib/api";
import { actions, EMPTY, getState, groupChanges, useStore } from "../lib/store";
import { mainOf } from "../lib/threads";
import { useForms } from "../lib/useForms";
import { DialogLayer } from "../ui/Dialog";
import { Key } from "../ui/Key";
import { PaneState } from "../ui/PaneState";
import { useScrollEdges } from "../ui/scrollEdges";
import {
  buildPaletteSections,
  type Category,
  FOUND,
  type PaletteSection,
  type Said,
  searchedChats,
} from "./paletteItems";

const CATEGORIES: Category[] = ["all", "groups", "members", "tasks", "messages", "library"];
/** How long typing pauses before the whole history and library are searched (ms). */
const SETTLE = 150;
/** Rows drawn as it opens or the search changes; more as one comes near their end (a project has a
 *  thousand tasks, and each key press and each row pointed at drew them all). */
const ROWS = 60;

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

/** Loads daemon-side history and library search results, tagged with the term and group they answer. */
function usePaletteRemoteSearch(active: number | null, api: Api | null, term: string) {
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
      const chats = searchedChats(getState().groups, active);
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

  return { found, libDocs, libFound };
}

/** Reads the tasks of all the project's threads, once something is searched for. */
function useProjectTasks(active: number | null, searching: boolean) {
  const connected = useStore((s) => s.connected);
  useEffect(() => {
    if (!searching || active === null || connected === false) return;
    const project = mainOf(getState().groups, active);
    void actions.loadProjectCards(project);
    void actions.loadClosedCards(project);
  }, [active, searching, connected]);
}

/** Measures palette label width so hits past a long title's ellipsis stay visible. */
function useLabelSideCut(list: RefObject<HTMLDivElement | null>, term: string) {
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
  }, [list]);

  // How many characters to keep on each side of the cut before the first hit (0: no cut). The hit
  // and a little after it (about two characters and the ellipsis) must fit, so the cut is measured.
  return (label: string) => {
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
}

function sliceSections(sections: PaletteSection[], limit: number) {
  const shown: (PaletteSection & { start: number })[] = [];
  let left = limit;
  let start = 0;
  for (const s of sections) {
    const some = s.items.slice(0, left);
    left -= some.length;
    if (some.length) {
      shown.push({ ...s, items: some, start });
      start += some.length;
    }
  }
  return shown;
}

function PaletteResults({
  list,
  shown,
  cat,
  term,
  idx,
  total,
  limit,
  side,
  onSelect,
  onRun,
  onGrow,
}: {
  list: RefObject<HTMLDivElement | null>;
  shown: (PaletteSection & { start: number })[];
  cat: Category;
  term: string;
  idx: number;
  total: number;
  limit: number;
  side: (label: string) => number;
  onSelect: (i: number) => void;
  onRun: (i: number) => void;
  onGrow: (next: number) => void;
}) {
  const { t } = useTranslation("app");
  return (
    <div
      id="palette-list"
      className="palette-results stack"
      role="listbox"
      aria-label={t("palette.results")}
      ref={list}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (limit < total && el.scrollHeight - el.scrollTop < 3 * el.clientHeight) onGrow(2 * limit);
      }}
    >
      {shown.map((s) => (
        <div key={s.key} className="palette-group" role="group" aria-label={s.title}>
          {cat === "all" && <h3 aria-hidden>{s.title}</h3>}
          {s.items.map((it, offset) => {
            const i = s.start + offset;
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
                onMouseMove={() => i !== idx && onSelect(i)}
                onClick={() => onRun(i)}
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
                {it.showBadge !== false && (
                  <span className={it.badgeTone ? `badge ${it.badgeTone}` : "badge"}>{it.badge}</span>
                )}
              </button>
            );
          })}
        </div>
      ))}
      {!total && <PaneState text={t("palette.noMatch")} />}
    </div>
  );
}

export function Palette({ onClose, onNew }: { onClose: () => void; onNew: () => void }) {
  const { t } = useTranslation(["app", "common", "tasks"]);
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const hasChanges = useStore((s) => !!groupChanges(s, s.active)?.roots.length);
  const members = useStore((s) => (s.active !== null ? (s.members[s.active] ?? EMPTY) : EMPTY));
  const cards = useStore((s) => s.cards);
  const messages = useStore((s) => (s.active !== null ? (s.messages[s.active] ?? EMPTY) : EMPTY));
  const api = useStore((s) => s.api);
  const forms = useForms(members);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<Category>("all");
  const [sel, setSel] = useState(0);
  const [drawn, setDrawn] = useState(ROWS);
  const list = useRef<HTMLDivElement>(null);
  useScrollEdges(list);
  const term = q.trim().toLowerCase();

  const { found, libDocs, libFound } = usePaletteRemoteSearch(active, api, term);
  useProjectTasks(active, !!term);
  const sections = useMemo(
    () =>
      buildPaletteSections({
        term,
        cat,
        groups,
        members,
        forms,
        cards,
        messages,
        found,
        libDocs,
        libFound,
        active,
        hasChanges,
        onNew,
        t,
      }),
    [term, cat, groups, members, forms, cards, messages, found, libDocs, libFound, active, hasChanges, onNew, t],
  );

  const items = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const idx = items.length ? Math.min(sel, items.length - 1) : 0;
  const side = useLabelSideCut(list, term);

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
      it.run();
    }
  };
  const limit = Math.max(drawn, idx + ROWS / 2);
  const shown = sliceSections(sections, limit);

  return (
    <DialogLayer title={t("rail.search")} onClose={onClose}>
      <div className="sheet-dialog" data-dialog="palette">
        <div className="palette-search">
          <Icon name="search" size="control" />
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
        <PaletteResults
          list={list}
          shown={shown}
          cat={cat}
          term={term}
          idx={idx}
          total={items.length}
          limit={limit}
          side={side}
          onSelect={setSel}
          onRun={run}
          onGrow={setDrawn}
        />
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
