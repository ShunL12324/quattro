// The tasks somebody dropped, behind a line of their own at the end of the board: each with the reason.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { type Card } from "../../lib/api";
import { useTeam } from "../../lib/store";
import { QuietLine } from "../../ui/QuietLine";
import { Unfold } from "../../ui/Unfold";
import { TaskRow } from "./TaskRow";
import { usePart } from "./usePart";

/** How many are listed at a time. */
const SHOWN = 20;
const NOBODY = new Set<string>();

export function Dropped({ groupId, cards, dropped }: { groupId: number; cards: Card[]; dropped: Card[] }) {
  const { t } = useTranslation("common");
  const members = useTeam(groupId);
  const forms = useForms(members);
  const [open, setOpen] = useState(false);
  const [shown, more] = usePart(dropped, SHOWN);
  return (
    <>
      <QuietLine open={open} count={dropped.length} onClick={() => setOpen(!open)}>
        {t("stage.dropped")}
      </QuietLine>
      <Unfold open={open}>
        <div className="board-stage-list">
          {shown.map((c) => (
            <TaskRow key={c.id} card={c} cards={cards} members={members} forms={forms} busy={NOBODY} />
          ))}
          {more}
        </div>
      </Unfold>
    </>
  );
}
