// Group overview in the main-area reader (「银雕」 design-next/pages.js groupOverview):
// the group's emblem, name and location sit in the reader title; below is the member roster sheet
// with each member's live portrait, role, engine and a click through to their member page.
import { useTranslation } from "react-i18next";

import { Avatar, EngineMark, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { ENGINES, type Member } from "../../lib/api";
import { roleLabel } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";

const engineName = (id: string) => ENGINES.find((e) => e[0] === id)?.[1] ?? id;

export function GroupOverview({
  groupId,
  remote,
  onRecruit,
}: {
  groupId: number;
  remote: boolean;
  onRecruit?: () => void;
}) {
  const { t } = useTranslation("panel");
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useForms(members);

  return (
    <div className="group-overview">
      <section className="panel-card">
        <div className="spread">
          <h2>{t("settings.members")}</h2>
          {!remote && onRecruit && (
            <button type="button" className="btn mini" onClick={onRecruit}>
              <Icon name="recruit" size={14} />
              {t("settings.recruit")}
            </button>
          )}
        </div>
        <div className="roster-list">
          {members.map((m) => (
            <button key={m.name} type="button" className="roster" onClick={() => actions.setView("member", m.name)}>
              <Avatar form={forms[m.name]} seed={m.name} size="md" working={m.status === "working"} />
              <b>{m.name}</b>
              <span className="roster-role fill clip">{roleLabel(m)}</span>
              <span className="roster-eng">
                <EngineMark id={m.engine} size={16} />
                <span className="clip">{engineName(m.engine)}</span>
              </span>
              <Icon name="chevron-right" size={14} />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
