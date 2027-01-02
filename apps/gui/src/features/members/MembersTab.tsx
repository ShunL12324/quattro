// The Members window: in a thread who does something there and who rests, then the project's others behind one line; in
// the project's main thread everybody.
import { type TFunction } from "i18next";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Member } from "../../lib/api";
import { isRetrying } from "../../lib/failed";
import { focusComposer } from "../../lib/focus";
import { nameAndTitle, roleLabel, shownName } from "../../lib/format";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { useForms } from "../../lib/useForms";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { Pane } from "../../ui/Pane";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";
import { Recruit } from "../members/Recruit";
import { floorThreads } from "../office/band/who";
import { personKey, stuckReader } from "../work/model";
import { Counts } from "./Counts";
import { MemberRow } from "./MemberRow";
import { projectRows, type Rows, threadRows } from "./rows";

export function MembersTab({ project, active }: { project: number; active: number }) {
  const { t } = useTranslation(["members", "app"]);
  const inThread = active !== project;
  const forms = useForms(useTeam(project));
  const groups = useStore((s) => s.groups);
  const members = useStore((s) => s.members);
  const retrying = useStore((s) => s.retrying);
  const threads = useMemo(() => floorThreads(groups, project, null).map((g) => g.id), [groups, project]);
  // who sits in the threads that were not opened yet, and the tasks, which say who is blocked; after that the events
  // keep both up to date
  const connected = useStore((s) => s.connected);
  const known = threads.join();
  useEffect(() => {
    if (connected === false) return;
    void actions.loadOffice(project);
    void actions.loadProjectCards(project);
  }, [project, known, connected]);
  const stuck = useStore(useMemo(() => stuckReader(threads), [threads]));
  const owner = inThread ? groups.find((g) => g.id === active)?.work?.owner : undefined;
  const { here, elsewhere } = useMemo((): { here: Rows; elsewhere: Rows } => {
    const seats = threads.flatMap((id) => members[id] ?? []);
    // (before the project's own list is read: one row for each person, however many threads they sit in)
    const byName = new Map<string, Member>();
    for (const m of [...(members[project] ?? []), ...seats]) if (!byName.has(m.name)) byName.set(m.name, m);
    const team = [...byName.values()];
    const memberRetrying = (m: Member) => isRetrying({ members, retrying }, m.group_id, m.name);
    const isStuck = (m: Member) => !memberRetrying(m) && personKey(m.group_id, m.name) in stuck;
    if (!inThread)
      return { here: projectRows(team, seats, isStuck, memberRetrying), elsewhere: { busy: [], rest: [] } };
    const { others, ...rows } = threadRows(team, members[active] ?? [], isStuck, owner, memberRetrying);
    return { here: rows, elsewhere: projectRows(others, seats, isStuck, memberRetrying) };
  }, [members, retrying, project, active, threads, inThread, stuck, owner]);
  const [adding, setAdding] = useState(false);
  const [resting, setResting] = useState(false);
  const [away, setAway] = useState(false);

  const memberRetrying = (m: Member) => isRetrying({ members, retrying }, m.group_id, m.name);
  const busyRows = (list: Member[]) =>
    list.length > 0 && (
      <div className="team-busy">
        {list.map((m) => (
          <MemberRow
            key={m.name}
            groupId={m.group_id}
            m={m}
            form={forms[m.name]}
            stuck={memberRetrying(m) ? undefined : stuck[personKey(m.group_id, m.name)]}
            baseMenu={menuOf}
          />
        ))}
      </div>
    );
  const restRows = (list: Member[]) =>
    list.length > 0 && (
      <div className="team-rest">
        {list.map((m) => (
          <RestingMember key={m.name} m={m} form={forms[m.name]} isOwner={m.name === owner} />
        ))}
      </div>
    );
  const failed = here.busy.filter((m) => m.status === "error" && !m.retry && !memberRetrying(m)).length;
  const blocked = here.busy.filter(
    (m) => (m.status !== "error" || !!m.retry) && !memberRetrying(m) && personKey(m.group_id, m.name) in stuck,
  ).length;
  const others = elsewhere.busy.length + elsewhere.rest.length;
  const othersWorking = elsewhere.busy.filter((m) => m.status === "working").length;
  return (
    <section className="members-tab">
      <header className="members-head">
        <div className="team-counts">
          <Counts project={project} active={active} failed={failed} blocked={blocked} />
        </div>
        <button
          type="button"
          className="btn ghost mini members-new"
          {...tip(t("list.add"))}
          aria-label={t("recruit.title")}
          onClick={() => setAdding(true)}
        >
          <Icon name="invite" size={16} />
          <span>{t("recruit.title")}</span>
        </button>
      </header>
      <Pane label={t("list.title")}>
        <div className="team-list">
          {inThread && <h4 className="team-part">{t("list.here")}</h4>}
          {busyRows(here.busy)}
          {inThread && !here.busy.length && !here.rest.length && <p className="team-nobody">{t("list.nobody")}</p>}
          {here.rest.length > 0 && (
            <QuietLine open={resting} count={here.rest.length} onClick={() => setResting(!resting)}>
              {t("list.resting")}
            </QuietLine>
          )}
          {resting && restRows(here.rest)}
          {others > 0 && (
            <div className="team-others">
              <QuietLine
                open={away}
                count={others}
                detail={othersWorking > 0 ? t("app:office.nowWorking", { count: othersWorking }) : undefined}
                onClick={() => setAway(!away)}
              >
                {t("list.elsewhere")}
              </QuietLine>
              {away && busyRows(elsewhere.busy)}
              {away && restRows(elsewhere.rest)}
            </div>
          )}
        </div>
      </Pane>
      {adding && <Recruit groupId={active} onClose={() => setAdding(false)} />}
    </section>
  );
}

/** Puts @name at the end of the open chat's draft and goes there. */
function mention(name: string) {
  const groupId = getState().active;
  if (groupId === null) return;
  actions.draft(groupId, (d) => {
    const sep = d.text && !/\s$/.test(d.text) ? " " : "";
    return { text: `${d.text}${sep}@${name} ` };
  });
  // (where the panel lies over the conversation it covers the field)
  if (getState().panelOver) actions.foldPanel(true);
  requestAnimationFrame(focusComposer);
}

/** What a right-click on a member offers. */
const menuOf = (t: TFunction<["members", "common", "chat"]>, name: string, groupId?: number): Action[] => [
  { id: "mention", label: t("live.mention", { name }), icon: "at", onSelect: () => mention(name) },
  { id: "profile", label: t("live.profile"), icon: "person", onSelect: () => actions.openMember(name, groupId) },
  { id: "log", label: t("live.log"), icon: "run", onSelect: () => actions.showMemberLog(name, "latest", groupId) },
];

/** Somebody at rest: the portrait and the name, in the line at the end. */
const RestingMember = memo(function RestingMember({
  m,
  form,
  isOwner = false,
}: {
  m: Member;
  form?: string;
  isOwner?: boolean;
}) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const open = useStore((s) => s.member?.name === m.name);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="resting"
        data-owner={isOwner ? "true" : undefined}
        aria-current={open ? "true" : undefined}
        {...tip(
          [
            nameAndTitle(m),
            isOwner ? t("list.owner") : "",
            roleLabel(m),
            m.status === "stopped" ? t("list.stopped") : "",
          ]
            .filter(Boolean)
            .join(" · "),
        )}
        onClick={() => actions.openMember(m.name)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          setMenu(anchorFromElement(e.currentTarget));
        }}
      >
        <Avatar form={form} size="sm" />
        <span className="clip">{shownName(m.name)}</span>
        {isOwner && <span className="resting-owner">{t("list.owner")}</span>}
      </button>
      {menu && (
        <ContextMenu
          label={t("live.actions")}
          items={menuOf(t, m.name)}
          pos={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) button.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
});
