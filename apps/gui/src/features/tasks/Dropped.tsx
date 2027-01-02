// The tasks somebody dropped, behind a line of their own at the end of the board: each with the reason.
import { useTranslation } from "react-i18next";

import { type Card } from "../../lib/api";
import { useTeam } from "../../lib/store";
import { useForms } from "../../lib/useForms";
import { QuietLine } from "../../ui/QuietLine";
import { Unfold } from "../../ui/Unfold";
import { TaskRow } from "./TaskRow";
import { usePart } from "../../ui/usePart";
import { usePartOpen } from "./usePartOpen";

/** How many are listed at a time. */
const SHOWN = 20;
const NOBODY = new Set<string>();

export function Dropped({
  groupId,
  cards,
  dropped,
  opened,
}: {
  groupId: number;
  cards: Card[];
  dropped: Card[];
  /** The row that is unfolded, if it is one of these. */
  opened?: number;
}) {
  const { t } = useTranslation("common");
  const members = useTeam(groupId);
  const forms = useForms(members);
  const at = dropped.findIndex((c) => c.id === opened);
  const [open, toggle] = usePartOpen(dropped[at]);
  const [shown, more] = usePart(dropped, SHOWN, at);
  return (
    <>
      <QuietLine open={open} count={dropped.length} onClick={toggle}>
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
