// Former members, in group settings: who was dismissed, when and by whom, and a way to bring each
// one back with its role, settings and (when its conversation is still there) its memory.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, EngineMark, Icon } from "../../design";
import { formsFor } from "../../design/helpers";
import type { FormerMember, Member } from "../../lib/api";
import { roleLabel, shortWhen } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";

export function FormerMembers({ groupId, former }: { groupId: number; former: FormerMember[] }) {
  const { t } = useTranslation("panel");
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const [busy, setBusy] = useState<number | null>(null);
  const active = new Set(members.map((m) => m.name));
  return (
    <ul className="former">
      {former.map((f) => {
        // the face it will have when it is back among the members there now
        const form = formsFor([...members, f])[f.name];
        const taken = active.has(f.name);
        const left = [
          f.removed_at ? t("former.leftAt", { when: shortWhen(f.removed_at) }) : t("former.left"),
          f.removed_by ? t("former.by", { name: f.removed_by }) : "",
          f.memory ? "" : t("former.noMemory"),
        ].filter(Boolean);
        return (
          <li className="former-item" key={f.id}>
            <span className="former-av">
              <Avatar form={form} size="sm" />
            </span>
            <span className="former-txt">
              <span className="former-name">
                <b>{f.name}</b>
                <span className="former-role">{roleLabel(f)}</span>
              </span>
              <span className="former-meta">
                <EngineMark id={f.engine} size={11} />
                {left.join(" · ")}
              </span>
            </span>
            <button
              type="button"
              className="btn btn--ghost btn--sm former-back"
              disabled={taken || busy !== null}
              aria-busy={busy === f.id}
              title={taken ? t("former.taken", { name: f.name }) : t("former.rejoinTitle", { name: f.name })}
              onClick={async () => {
                setBusy(f.id);
                await actions.rejoin(groupId, f.id);
                setBusy(null);
              }}
            >
              <Icon name="reply" size={13} />
              {t("former.rejoin")}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
