// The members under the flat map/plan: only unlinked active people stay immediately visible so people already shown
// on the map/plan are not repeated in a second always-open list. The full roster, live actions, and member controls
// remain one click away behind one compact line at the bottom.
import { type TFunction } from "i18next";
import { memo, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Member } from "../../lib/api";
import { focusComposer } from "../../lib/focus";
import { nameAndTitle, roleLabel, shownName } from "../../lib/format";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { useForms } from "../../lib/useForms";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";
import { floorThreads } from "../office/band/who";
import { modelReader, personKey, stuckReader } from "../space/model";
import { shownInMapNames } from "../space/overview";
import { MemberRow } from "./MemberRow";
import { projectRows, threadRows } from "./rows";

const isUrgentActive = (m: Member, isStuck: (x: Member) => boolean) =>
  m.status === "working" || m.status === "error" || m.waiting?.kind === "boss" || isStuck(m);

export function MemberList({ project, active, onAdd }: { project: number; active: number; onAdd?: () => void }) {
  const { t } = useTranslation(["members", "app"]);
  const team = useTeam(project);
  const forms = useForms(team);
  const groups = useStore((s) => s.groups);
  const members = useStore((s) => s.members);
  const inThread = active !== project;
  const here = inThread ? active : null;
  const threads = useMemo(
    () => (inThread ? [active] : floorThreads(groups, project, null).map((g) => g.id)),
    [groups, project, active, inThread],
  );
  const readModel = useMemo(() => modelReader(project, forms), [project, forms]);
  const model = useStore((s) => readModel(s, here));
  const stuck = useStore(useMemo(() => stuckReader(threads), [threads]));
  const { unlinked, rosterBusy, rest, rosterWorking } = useMemo(() => {
    const projectTeam = members[project] ?? [];
    const seats = threads.flatMap((id) => members[id] ?? []);
    // (before the project's own list is read: one row for each person, however many threads they sit in)
    const byName = new Map<string, Member>();
    for (const m of [...projectTeam, ...seats]) if (!byName.has(m.name)) byName.set(m.name, m);
    const fullTeam = [...byName.values()];
    const isStuck = (m: Member) => personKey(m.group_id, m.name) in stuck;
    const { busy, rest: resting } = inThread
      ? threadRows(fullTeam, seats, isStuck)
      : projectRows(fullTeam, seats, isStuck);
    const shown = shownInMapNames(model, active, project);
    const unlinkedNow: Member[] = [];
    const foldedBusy: Member[] = [];
    for (const m of busy) {
      if (isUrgentActive(m, isStuck) && !shown.has(m.name)) unlinkedNow.push(m);
      else foldedBusy.push(m);
    }
    const working = foldedBusy.filter((m) => m.status === "working").length;
    return { unlinked: unlinkedNow, rosterBusy: foldedBusy, rest: resting, rosterWorking: working };
  }, [members, project, threads, inThread, stuck, model, active]);
  const ownerName = useMemo(
    () => (inThread ? groups.find((g) => g.id === active)?.work?.owner : undefined),
    [groups, active, inThread],
  );
  const [openFor, setOpenFor] = useState<number | null>(null);
  const open = openFor === active;
  const rosterCount = rosterBusy.length + rest.length;
  if (!unlinked.length && !rosterCount && !onAdd) return null;
  const rosterDetail = inThread && rosterWorking > 0 ? t("app:office.nowWorking", { count: rosterWorking }) : undefined;
  const addButton = onAdd && (
    <div className="team-roster-foot">
      <button type="button" className="btn ghost mini team-roster-add" {...tip(t("list.add"))} onClick={onAdd}>
        <Icon name="invite" size={14} />
        {t("recruit.title")}
      </button>
    </div>
  );
  return (
    <section className="team-list" data-open={open ? "true" : "false"} aria-label={t("list.title")}>
      {unlinked.length > 0 && (
        <div className="team-busy">
          {unlinked.map((m) => (
            <MemberRow
              key={m.name}
              groupId={m.group_id}
              m={m}
              form={forms[m.name]}
              stuck={stuck[personKey(m.group_id, m.name)]}
              baseMenu={menuOf}
            />
          ))}
        </div>
      )}
      {rosterCount > 0 ? (
        <>
          <QuietLine
            open={open}
            count={rosterCount}
            detail={rosterDetail}
            onClick={() => setOpenFor(open ? null : active)}
          >
            {t(unlinked.length > 0 ? "list.others" : "list.title")}
          </QuietLine>
          {open && (
            <div className="team-roster-body">
              {rosterBusy.length > 0 && (
                <div className="team-busy">
                  {rosterBusy.map((m) => (
                    <MemberRow
                      key={m.name}
                      groupId={m.group_id}
                      m={m}
                      form={forms[m.name]}
                      stuck={stuck[personKey(m.group_id, m.name)]}
                      baseMenu={menuOf}
                    />
                  ))}
                </div>
              )}
              {rest.length > 0 && (
                <div className="team-rest">
                  {rest.map((m) => (
                    <RestingMember key={m.name} m={m} form={forms[m.name]} isOwner={m.name === ownerName} />
                  ))}
                </div>
              )}
              {addButton}
            </div>
          )}
        </>
      ) : (
        addButton
      )}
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
