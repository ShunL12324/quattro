// Search (Ctrl/⌘ K; design/js/pages/settings.js palette()): a command palette. The field is the
// top of the sheet, the results come in groups (go to · members · tasks · messages) with the
// matched text marked, and a fixed line of key hints sits at the bottom. The arrow keys move
// through every group's rows and Enter opens one.
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, GroupMark, Icon } from "../design";
import { useForms } from "../design/helpers";
import type { Message } from "../lib/api";
import { jumpToMessage } from "../lib/focus";
import { plain, shortWhen } from "../lib/format";
import { actions, EMPTY, groupChanges, useStore } from "../lib/store";
import { DialogLayer } from "../ui/Dialog";
import { Key } from "../ui/Key";
import { useScrollEdges } from "../ui/scrollEdges";

type Item = { key: string; icon: ReactNode; label: string; kind: string; run: () => void };
type Section = { key: string; title: string; items: Item[] };

/** Messages listed before anything is typed, and at most while searching. */
const RECENT = 20;
const FOUND = 50;
/** How long typing pauses before the whole history is searched (ms). */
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
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useScrollEdges(list);
  const term = q.trim().toLowerCase();

  // The whole history's matches, from the daemon: the chat has loaded only its latest pages. Kept
  // with the words and group they answer, so a late answer to older words shows nothing.
  const api = useStore((s) => s.api);
  const [found, setFound] = useState<{ term: string; group: number; list: Message[] } | null>(null);
  useEffect(() => {
    if (!term || active === null || !api) return;
    const timer = window.setTimeout(() => {
      api.messages(active, { q: term, limit: FOUND }).then(
        (list) => setFound({ term, group: active, list }),
        () => {},
      );
    }, SETTLE);
    return () => clearTimeout(timer);
  }, [term, active, api]);

  const sections = useMemo(() => {
    const kind = {
      group: t("palette.kind.group"),
      member: t("palette.kind.member"),
      panel: t("palette.kind.panel"),
      settings: t("palette.kind.settings"),
      command: t("palette.kind.command"),
    };
    const icon = (name: string) => <Icon name={name} size={16} />;
    const go: Item[] = [
      ...groups.map((g) => ({
        key: `g${g.id}`,
        icon: <GroupMark id={g.id} />,
        label: g.name,
        kind: g.id === active ? t("palette.currentGroup") : kind.group,
        run: () => actions.open(g.id),
      })),
      { key: "new", icon: icon("plus"), label: t("newGroup.title"), kind: kind.command, run: onNew },
      {
        key: "settings",
        icon: icon("dial"),
        label: t("palette.settings"),
        kind: kind.settings,
        run: () => actions.appSettings(true),
      },
      ...(active !== null
        ? [
            {
              key: "chat",
              icon: icon("chat"),
              label: t("palette.chat"),
              kind: kind.command,
              run: () => actions.setView("chat"),
            },
            {
              key: "tasks",
              icon: icon("tasks"),
              label: t("palette.tasks"),
              kind: kind.panel,
              run: () => actions.showTab("tasks"),
            },
            ...(hasChanges
              ? [
                  {
                    key: "changes",
                    icon: icon("branch"),
                    label: t("palette.changes"),
                    kind: kind.panel,
                    run: () => actions.showChanges(),
                  },
                ]
              : []),
            {
              key: "files",
              icon: icon("folder"),
              label: t("palette.files"),
              kind: kind.panel,
              run: () => actions.showTab("files"),
            },
            {
              key: "set",
              icon: icon("dial"),
              label: t("palette.groupSettings"),
              kind: kind.settings,
              run: () => actions.openSettings(),
            },
          ]
        : []),
    ];
    const people: Item[] = members.map((m) => ({
      key: `m${m.id}`,
      icon: <Avatar form={forms[m.name]} seed={m.name} size="sm" />,
      label: m.is_lead || !m.role ? m.name : `${m.name} · ${m.role}`,
      kind: m.is_lead ? t("common:role.lead") : kind.member,
      run: () => actions.setView("member", m.name),
    }));
    const tasks: Item[] = cards.map((c) => ({
      key: `c${c.id}`,
      icon: icon("tasks"),
      label: c.assignee ? `#${c.id} ${c.title} · ${c.assignee}` : `#${c.id} ${c.title}`,
      kind: t(`common:stage.${c.status}`),
      run: () => actions.openCard(c.id),
    }));
    const said: Item[] = [];
    if (active !== null) {
      // newest first: what the chat has loaded, and while searching what the daemon found further back
      const far = term && found?.term === term && found.group === active ? found.list : EMPTY;
      const pool = far.length ? [...new Map([...far, ...messages].map((m) => [m.id, m])).values()] : messages;
      if (far.length) pool.sort((a, b) => a.id - b.id);
      for (let i = pool.length - 1; i >= 0 && said.length < (term ? FOUND : RECENT); i--) {
        const m = pool[i] as Message;
        if (m.kind === "system") continue;
        const label = plain(m.text).replace(/\s+/g, " ").trim();
        if (!label) continue;
        if (term && !label.toLowerCase().includes(term) && !m.sender.toLowerCase().includes(term)) continue;
        said.push({
          key: `t${m.id}`,
          icon: icon("chat"),
          label,
          kind: `${m.sender} · ${shortWhen(m.created_at)}`,
          run: () => {
            actions.setView("chat");
            void jumpToMessage(active, m.id);
          },
        });
      }
    }
    const hit = (i: Item) => !term || i.label.toLowerCase().includes(term) || i.kind.toLowerCase().includes(term);
    return [
      { key: "go", title: t("palette.section.go"), items: go.filter(hit) },
      { key: "members", title: t("palette.section.members"), items: people.filter(hit) },
      { key: "tasks", title: t("palette.section.tasks"), items: tasks.filter(hit) },
      { key: "messages", title: t("palette.section.messages"), items: said },
    ].filter((s) => s.items.length) satisfies Section[];
  }, [term, groups, members, forms, cards, messages, found, active, hasChanges, onNew, t]);

  const items = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const idx = items.length ? Math.min(sel, items.length - 1) : 0;

  // A hit past a long title's ellipsis keeps the title's start and the hit
  // (design/js/pages/settings.js bindPalette()): the labels' width and font are read from the
  // drawn list, then each title is measured against them.
  const [box, setBox] = useState<{ width: number; font: string; em: number } | null>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const sizes = new ResizeObserver(() => {
      const label = el.querySelector<HTMLElement>(".palette-entry > .clip");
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

  // the row picked with the keyboard stays in view; a new search starts at the top
  useLayoutEffect(() => {
    list.current?.querySelectorAll<HTMLElement>(".palette-entry")[idx]?.scrollIntoView({ block: "nearest" });
  }, [idx, items.length]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [term]);

  const run = (i: number) => {
    const it = items[i];
    if (it) {
      onClose();
      void it.run();
    }
  };
  let row = -1;
  return (
    <DialogLayer title={t("rail.search")} onClose={onClose}>
      <div className="sheet-dialog" data-dialog="palette">
        <div className="palette-search line">
          <Icon name="search" size={18} />
          <input
            autoFocus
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
        <div
          id="palette-list"
          className="palette-results stack"
          role="listbox"
          aria-label={t("palette.results")}
          ref={list}
        >
          {sections.map((s) => (
            <div key={s.key} className="palette-group" role="group" aria-label={s.title}>
              <h3 aria-hidden>{s.title}</h3>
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
                    aria-label={`${it.label} · ${it.kind}`}
                    className="line palette-entry"
                    onMouseMove={() => i !== idx && setSel(i)}
                    onClick={() => run(i)}
                  >
                    {it.icon}
                    <span className="clip fill">
                      <Marked text={it.label} term={term} side={side(it.label)} />
                    </span>
                    <small className="result-kind">
                      <Marked text={it.kind} term={term} />
                    </small>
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
