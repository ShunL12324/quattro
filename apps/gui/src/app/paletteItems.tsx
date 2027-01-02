// Builds command palette sections across groups, threads, members, tasks, messages, and library docs.
import type { TFunction } from "i18next";
import type { ReactNode } from "react";

import { Avatar, GroupMark, Icon } from "../design";
import type { Card, Group, LibraryDoc, LibrarySearchHit, Member, Message } from "../lib/api";
import { cardStanding } from "../lib/cards";
import { goTo } from "../lib/focus";
import { plain, shortWhen, shownName } from "../lib/format";
import { isSearchableMessage } from "../lib/model/messages";
import { actions, EMPTY, threadToOpen } from "../lib/store";
import { goToTask } from "../lib/taskPlace";
import { mainOf, projectOf, several, threadsOf, threadsOn, threadTitle } from "../lib/threads";
import { KindIcon } from "../ui/KindIcon";

export type Category = "all" | "groups" | "members" | "tasks" | "messages" | "library";
type BadgeTone = "good" | "warn" | "bad" | "info";

interface PaletteItem {
  key: string;
  icon: ReactNode;
  label: string;
  detail?: string;
  badge: string;
  badgeTone?: BadgeTone;
  showBadge?: boolean;
  run: () => void;
}

/** A message and the chat it is in (the open group, or another thread of its project). */
export interface Said {
  chat: number;
  m: Message;
}

export interface PaletteSection {
  key: Exclude<Category, "all">;
  title: string;
  items: PaletteItem[];
}

export interface PaletteSectionInput {
  term: string;
  cat: Category;
  groups: Group[];
  members: Member[];
  forms: Record<string, string>;
  /** The tasks of each chat, as far as they are read. */
  cards: Record<number, Card[]>;
  messages: Message[];
  found: { term: string; group: number; list: Said[] } | null;
  libDocs: { group: number; list: LibraryDoc[] } | null;
  libFound: { term: string; group: number; list: LibrarySearchHit[] } | null;
  active: number | null;
  hasChanges: boolean;
  onNew: () => void;
  t: TFunction<["app", "common", "tasks"]>;
}

/** Messages listed before anything is typed, and at most while searching. */
const RECENT = 20;
export const FOUND = 50;

/** The chats a search looks in: the project's main one and all its threads, closed ones too. Where a thing was
 *  said or done is what one forgets. */
export function searchedChats(groups: Group[], active: number): number[] {
  const project = mainOf(groups, active);
  return [project, ...threadsOf(groups, project).flatMap((g) => (g.draft ? [] : [g.id]))];
}

/** The title of a chat, where the project has several. */
const titlesIn = (groups: Group[], active: number) => {
  const many = several(groups, active);
  return (chat: number) => {
    const g = many ? groups.find((x) => x.id === chat) : undefined;
    return g && threadTitle(g);
  };
};

const icon = (name: string) => <Icon name={name} size="control" />;

function buildGoItems(opts: {
  groups: Group[];
  active: number | null;
  hasChanges: boolean;
  onNew: () => void;
  kind: Record<"group" | "panel" | "settings" | "command", string>;
  t: TFunction<["app", "common", "tasks"]>;
}): PaletteItem[] {
  const { groups, active, hasChanges, onNew, kind, t } = opts;
  const settingsLabel = t("palette.settings");
  return [
    ...groups
      .filter((g) => g.project === undefined)
      .map((g) => {
        const current = groups.some((x) => x.id === active && projectOf(x) === g.id);
        const detail = current ? t("palette.currentGroup") : undefined;
        return {
          key: `g${g.id}`,
          icon: <GroupMark id={g.id} />,
          label: g.name,
          detail,
          badge: kind.group,
          showBadge: !current,
          run: () => actions.open(threadToOpen(g.id)),
        };
      }),
    { key: "new", icon: icon("plus"), label: t("newGroup.title"), badge: kind.command, run: onNew },
    {
      key: "schedules",
      icon: icon("clock"),
      label: t("palette.schedules"),
      badge: kind.command,
      run: () => actions.openSchedules(),
    },
    {
      key: "settings",
      icon: icon("dial"),
      label: settingsLabel,
      badge: kind.command,
      run: () => actions.appSettings(true),
    },
    ...(active !== null
      ? [
          {
            key: "chat",
            icon: icon("chat"),
            label: t("palette.chat"),
            badge: kind.command,
            run: () => {
              actions.closeSchedules();
              actions.closeMember();
            },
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
              ]
            : []),
          {
            key: "files",
            icon: icon("folder"),
            label: t("palette.files"),
            badge: kind.panel,
            run: () => actions.showPage("files"),
          },
          {
            key: "members",
            icon: icon("people"),
            label: t("palette.members"),
            badge: kind.panel,
            run: () => actions.showPage("members"),
          },
          {
            key: "library",
            icon: icon("library"),
            label: t("palette.library"),
            badge: kind.panel,
            run: () => actions.showPage("library"),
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
}

function buildLibraryItems(
  input: Pick<PaletteSectionInput, "active" | "term" | "libFound" | "libDocs">,
  badge: string,
) {
  const { active, term, libFound, libDocs } = input;
  if (active === null) return [];
  const docs: PaletteItem[] = [];
  const docLimit = term ? FOUND : RECENT;
  if (term && libFound?.term === term && libFound.group === active) {
    for (const h of libFound.list) {
      if (docs.length >= docLimit) break;
      docs.push({
        key: `l:${h.doc.name}`,
        icon: <KindIcon name={h.doc.name} size="control" />,
        label: h.doc.name,
        detail: h.lines[0]?.[1] || h.doc.summary || undefined,
        badge,
        showBadge: false,
        run: () => actions.openLibrary(h.doc.name),
      });
    }
    return docs;
  }
  if (libDocs?.group === active) {
    for (const d of libDocs.list) {
      if (docs.length >= docLimit) break;
      if (term && !d.name.toLowerCase().includes(term) && !d.summary.toLowerCase().includes(term)) continue;
      docs.push({
        key: `l:${d.name}`,
        icon: <KindIcon name={d.name} size="control" />,
        label: d.name,
        detail: d.summary || undefined,
        badge,
        showBadge: false,
        run: () => actions.openLibrary(d.name),
      });
    }
  }
  return docs;
}

function buildMessageItems(
  input: Pick<PaletteSectionInput, "active" | "term" | "groups" | "messages" | "found" | "t">,
) {
  const { active, term, groups, messages, found, t } = input;
  if (active === null) return [];
  const said: PaletteItem[] = [];
  const titleOf = titlesIn(groups, active);
  // newest first: what the chat has loaded, and while searching what the daemon found further back
  const far = term && found?.term === term && found.group === active ? found.list : EMPTY;
  const here = messages.map((m) => ({ chat: active, m }));
  const pool = far.length ? [...new Map([...far, ...here].map((x) => [x.m.id, x])).values()] : here;
  if (far.length) pool.sort((a, b) => a.m.id - b.m.id);
  const limit = term ? FOUND : RECENT;
  for (let i = pool.length - 1; i >= 0 && said.length < limit; i--) {
    const { chat, m } = pool[i];
    if (!isSearchableMessage(m)) continue;
    const label = plain(m.text).replace(/\s+/g, " ").trim();
    if (!label) continue;
    const sender = m.sender === "boss" ? t("common:role.you") : shownName(m.sender);
    if (
      term &&
      !label.toLowerCase().includes(term) &&
      !m.sender.toLowerCase().includes(term) &&
      !sender.toLowerCase().includes(term)
    ) {
      continue;
    }
    said.push({
      key: `t${m.id}`,
      icon: icon("chat"),
      label,
      detail: [sender, shortWhen(m.created_at), titleOf(chat)].filter(Boolean).join(" · "),
      badge: t("palette.section.messages"),
      showBadge: false,
      run: () => {
        actions.closeMember();
        void goTo(chat, m.id);
      },
    });
  }
  return said;
}

/** One state word and tone for a task, matching its page and the list. */
function taskBadge(c: Card, t: TFunction<["app", "common", "tasks"]>): { badge: string; badgeTone?: BadgeTone } {
  const how = cardStanding(c);
  if (how === "boss") return { badge: t("common:flag.needs"), badgeTone: "warn" };
  if (how === "stuck") return { badge: t("common:flag.blocked"), badgeTone: "bad" };
  if (how === "question") return { badge: t("tasks:open.question"), badgeTone: "warn" };
  if (how === "handed") return { badge: t("tasks:open.finished") };
  if (how === "doing") {
    if (c.open?.kind === "sent_back") return { badge: t("tasks:open.sent_back") };
    return { badge: t("common:stage.doing"), badgeTone: "info" };
  }
  if (how === "done") return { badge: t("common:stage.done"), badgeTone: "good" };
  if (how === "dropped") return { badge: t("common:stage.dropped") };
  return { badge: t("common:stage.todo") };
}

/** The open chat's tasks; while searching, those of the whole project, the open chat's first. */
function buildTaskItems(input: Pick<PaletteSectionInput, "active" | "term" | "groups" | "cards" | "t">) {
  const { active, term, groups, cards, t } = input;
  if (active === null) return [];
  const chats = term ? new Set([active, ...searchedChats(groups, active)]) : [active];
  const titleOf = titlesIn(groups, active);
  const tasks: PaletteItem[] = [];
  for (const chat of chats) {
    const title = titleOf(chat);
    for (const c of cards[chat] ?? EMPTY) {
      const { badge, badgeTone } = taskBadge(c, t);
      const label = `#${c.id} ${c.title}`;
      // (not by the thread's title: that would find every task in it)
      if (term && ![label, c.assignee ?? "", badge].some((words) => words.toLowerCase().includes(term))) continue;
      tasks.push({
        key: `c${c.id}`,
        icon: icon("tasks"),
        label,
        detail: [c.assignee && shownName(c.assignee), title].filter(Boolean).join(" · ") || undefined,
        badge,
        badgeTone,
        run: () => void goToTask(c.id, chat),
      });
    }
  }
  return tasks;
}

export function buildPaletteSections(input: PaletteSectionInput): PaletteSection[] {
  const { term, cat, groups, members, forms, active, hasChanges, onNew, t } = input;
  const kind = {
    group: t("palette.kind.group"),
    member: t("palette.kind.member"),
    library: t("palette.kind.library"),
    panel: t("palette.kind.panel"),
    settings: t("palette.kind.settings"),
    command: t("palette.kind.command"),
  };
  const go = buildGoItems({ groups, active, hasChanges, onNew, kind, t });
  // threads by their title, once there are words to find them by (they have a column of their own)
  const threads: PaletteItem[] = groups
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
  const people: PaletteItem[] = members.map((m) => ({
    key: `m${m.id}`,
    icon: <Avatar form={forms[m.name]} seed={m.name} size="sm" />,
    label: shownName(m.name),
    detail: m.title || (m.is_lead ? undefined : m.role),
    badge: m.is_lead ? t("common:role.lead") : kind.member,
    showBadge: m.is_lead,
    run: () => actions.openMember(m.name),
  }));
  const docs = buildLibraryItems(input, kind.library);
  const said = buildMessageItems(input);
  const hit = (i: PaletteItem) =>
    !term ||
    i.label.toLowerCase().includes(term) ||
    (i.detail?.toLowerCase().includes(term) ?? false) ||
    i.badge.toLowerCase().includes(term);
  const allSections: PaletteSection[] = [
    { key: "groups", title: t("palette.section.go"), items: [...threads, ...go.filter(hit)] },
    { key: "members", title: t("palette.section.members"), items: people.filter(hit) },
    { key: "tasks", title: t("palette.section.tasks"), items: buildTaskItems(input) },
    { key: "messages", title: t("palette.section.messages"), items: said },
    { key: "library", title: t("palette.section.library"), items: docs },
  ];
  return allSections.filter((s) => (cat === "all" || s.key === cat) && s.items.length);
}
