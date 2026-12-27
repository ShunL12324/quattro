// The members under the space: a line for each who does something: who asks the boss and who is stuck first, then who
// works, then who waits. In Headquarters that is the whole project, and those at rest are behind one line at the end. In a
// thread it is what they do there, then who has worked in it; everybody else is behind that line.
// - working: the current command and how long;
// - waiting: what for and how long (only waiting on the boss stands out, and 待你决定 opens it);
// - blocked: why, in the words of the space; idle: name and role; error: the result and 重试 (only then); stopped: the result.
// Hovering or focusing a working row shows its whole command, the steps before it and the tokens; a click or
// Enter opens the member's window; right-click or Shift+F10: mention, window, run log, stop.
import { type TFunction } from "i18next";
import { memo, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import { useForms } from "../../design/helpers";
import { type Member } from "../../lib/api";
import { focusComposer } from "../../lib/focus";
import { nameAndTitle, roleLabel, shownName } from "../../lib/format";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";
import { floorThreads } from "../office/band/who";
import { personKey, stuckReader } from "../space/model";
import { MemberRow } from "./MemberRow";
import { projectRows, threadRows } from "./rows";

export function MemberList({ project, active }: { project: number; active: number }) {
  const { t } = useTranslation("members");
  const team = useTeam(project);
  const forms = useForms(team);
  const groups = useStore((s) => s.groups);
  const members = useStore((s) => s.members);
  const inThread = active !== project;
  const threads = useMemo(
    () => (inThread ? [active] : floorThreads(groups, project, null).map((g) => g.id)),
    [groups, project, active, inThread],
  );
  // (as the space over the list says it)
  const stuck = useStore(useMemo(() => stuckReader(threads), [threads]));
  const { busy, rest } = useMemo(() => {
    const team = members[project] ?? [];
    const seats = threads.flatMap((id) => members[id] ?? []);
    const isStuck = (m: Member) => personKey(m.group_id, m.name) in stuck;
    return inThread ? threadRows(team, seats, isStuck) : projectRows(team, seats, isStuck);
  }, [members, project, threads, inThread, stuck]);
  const [open, setOpen] = useState(false);
  return (
    <section className="team-list" aria-label={t("list.title")}>
      {busy.length > 0 && (
        <div className="team-busy">
          {busy.map((m) => (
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
        <QuietLine open={open} count={rest.length} onClick={() => setOpen(!open)}>
          {t(inThread ? "list.others" : "list.resting")}
        </QuietLine>
      )}
      {open && rest.length > 0 && (
        <div className="team-rest">
          {rest.map((m) => (
            <RestingMember key={m.name} m={m} form={forms[m.name]} />
          ))}
        </div>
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
const RestingMember = memo(function RestingMember({ m, form }: { m: Member; form?: string }) {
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
        aria-current={open ? "true" : undefined}
        {...tip(
          [nameAndTitle(m), roleLabel(m), m.status === "stopped" ? t("list.stopped") : ""].filter(Boolean).join(" · "),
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
