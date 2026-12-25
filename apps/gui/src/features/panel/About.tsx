// The last messages about a step, under its row in the panel: a click shows one in the chat.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import type { Message } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { previewText } from "../../lib/format";
import { useStore, useTeam } from "../../lib/store";
import { Between } from "../chat/Between";

const SHOWN = 2;

export function About({ groupId, card }: { groupId: number; card: number }) {
  const { t } = useTranslation("panel");
  const api = useStore((s) => s.api)!;
  const members = useTeam(groupId);
  const forms = useForms(members);
  // (read again when something new is said)
  const newest = useStore((s) => s.messages[groupId]?.slice(-1)[0]?.id);
  const [found, setFound] = useState<Message[] | null>(null);
  useEffect(() => {
    let live = true;
    api.messages(groupId, { card, limit: 20 }).then(
      (list) => live && setFound(list.filter((m) => m.kind !== "system").slice(-SHOWN)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, groupId, card, newest]);
  if (!found) return null;
  return (
    <>
      <dt>{t("thread.said")}</dt>
      <dd>
        {!found.length && <span className="none">{t("thread.noWords")}</span>}
        {found.map((m) => (
          <button key={m.id} type="button" className="rp-between" onClick={() => void goTo(groupId, m.id)}>
            <Between
              m={m}
              to={m.mentions.filter((n) => members.some((x) => x.name === n))}
              groupId={groupId}
              form={forms[m.sender]}
            >
              <p>{previewText(m)}</p>
            </Between>
          </button>
        ))}
      </dd>
    </>
  );
}
