// The finished threads of a project, in their window (ui/Finished.tsx).
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { type Group } from "../lib/api";
import { plain, shortWhen } from "../lib/format";
import { actions, useStore } from "../lib/store";
import { threadsOf, threadTitle } from "../lib/threads";
import { FinishedWindow } from "../ui/Finished";
import { tip } from "../ui/tooltip";

const text = (g: Group) => `${threadTitle(g)} ${g.result ?? ""} ${g.last_line?.text ?? ""}`;

export function FinishedThreads({ project, onClose }: { project: number; onClose: () => void }) {
  const { t } = useTranslation("app");
  const groups = useStore((s) => s.groups);
  const threads = useMemo(
    () =>
      threadsOf(groups, project)
        .filter((g) => g.closed_at)
        .sort((a, b) => b.closed_at!.localeCompare(a.closed_at!)),
    [groups, project],
  );
  return (
    <FinishedWindow
      title={t("threads.finished.title")}
      find={t("threads.finished.find")}
      none={t("threads.finished.none")}
      items={threads}
      text={text}
      onClose={onClose}
      row={(g) => (
        <button
          key={g.id}
          type="button"
          className="finished-row two"
          data-group={g.id}
          onClick={() => {
            onClose();
            void actions.open(g.id);
          }}
        >
          <Icon name="check" size={16} />
          <span className="finished-copy">
            <span className="clip" {...tip(threadTitle(g), { clipped: true })}>
              {threadTitle(g)}
            </span>
            {g.result && <small className="clip">{plain(g.result)}</small>}
          </span>
          {g.closed_at && <time dateTime={g.closed_at}>{shortWhen(g.closed_at)}</time>}
        </button>
      )}
    />
  );
}
