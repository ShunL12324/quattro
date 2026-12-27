// An open diff over the place it was opened from, and the marks of a changed file.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { type Commit, type DiffText, errorText, inTauri, isRemote } from "../../lib/api";
import { reveal } from "../../lib/reveal";
import { actions } from "../../lib/store";
import { type Action, Actions } from "../../ui/Actions";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { Detail } from "../panel/Detail";
import { type Step } from "../panel/DetailPage";
import { type useLoadedDetail } from "../panel/useLoadedDetail";
import { Diff } from "./Diff";
import { type OpenDiff, statusOf } from "./files";
import { isOneSided, type View, VIEWS } from "./parse";
import { parseDiff } from "./parse";

/** A file's change counts (`+54 −8`), or the change word when git can't count lines (or deleted/conflict). */
export function FileCounts({
  status,
  added,
  removed,
}: {
  status: string;
  added?: number | null;
  removed?: number | null;
}) {
  const { t } = useTranslation("changes");
  const name = statusOf(status);
  const word = name ? t(`status.${name}.short`) : status;
  const counted = typeof added === "number" && typeof removed === "number" && status !== "D" && status !== "U";
  const wordTone = status === "D" ? "is-bad" : status === "U" ? "is-warn" : "";
  return (
    <span className="change-counts" {...tip(name ? t(`status.${name}.full`) : status)}>
      {counted ? (
        <>
          {added > 0 && <small className="chg-add">+{added}</small>}
          {removed > 0 && <small className="chg-del">−{removed}</small>}
          {!added && !removed && <small className="chg-word">{word}</small>}
        </>
      ) : (
        <small className={`chg-word ${wordTone}`}>{word}</small>
      )}
    </span>
  );
}

const NO_MORE: Action[] = [];

/** A change or a commit as a page: its name and how much changed, one line about it, then the lines. The name
 *  stands there while the lines are read, and when they cannot be. */
export function DiffPage({
  back,
  detail,
  step,
  shows,
  title,
  sub,
  commits,
  oneFile = false,
  more = NO_MORE,
}: {
  back: string;
  detail: { shown: { value?: DiffText; error?: unknown } | null; close: () => void; retry: () => void };
  step?: Step;
  shows: string;
  title: string;
  sub: string;
  /** The commits it is made of, when there are several. */
  commits?: Commit[];
  /** The title is the file's name; else each file is named over its lines. */
  oneFile?: boolean;
  /** What else can be done with it, in the menu under the views. */
  more?: Action[];
}) {
  const { t } = useTranslation(["changes", "common"]);
  const text = detail.shown?.value?.text;
  const error = detail.shown?.error;
  const parsed = useMemo(() => (text !== undefined ? parseDiff(text) : null), [text]);
  // (an older daemon does not say how much a cut one changes: then no number, not the part shown)
  const { added, removed } = detail.shown?.value ?? {};
  const counts =
    typeof added === "number" && typeof removed === "number" ? { added, removed } : !parsed?.truncated && parsed;
  // the view chosen stays while the page steps from change to change
  const [view, setView] = useState<View>("join");
  const copy = () => void navigator.clipboard.writeText(text!).catch((e) => actions.fail(errorText(e)));
  const items: Action[] = [
    ...(parsed && !isOneSided(parsed)
      ? VIEWS.map((v) => ({ id: v, label: t(`view.${v}`), selected: v === view, onSelect: () => setView(v) }))
      : []),
    ...(text
      ? [{ id: "copy", label: t("copyDiff"), icon: "copy", separatorBefore: !isOneSided(parsed!), onSelect: copy }]
      : []),
    ...more,
  ];
  return (
    <Detail
      back={back}
      onBack={detail.close}
      wide
      step={step}
      shows={shows}
      className="diff-reader"
      title={
        <>
          {title}
          {counts && (counts.added > 0 || counts.removed > 0) && (
            <>
              {" "}
              <span className="change-counts">
                {counts.added > 0 && <small className="chg-add">+{counts.added}</small>}
                {counts.removed > 0 && <small className="chg-del">−{counts.removed}</small>}
              </span>
            </>
          )}
        </>
      }
      sub={sub}
      tools={items.length > 0 && <Actions compact label={t("diffMore")} items={items} />}
    >
      {commits && commits.length > 1 && (
        <details className="commit-log">
          <summary>{t("commitsInside")}</summary>
          {commits.map((c) => (
            <div key={c.sha} className="commit-row">
              <span className="commit-subject clip">{c.subject}</span>
              <code className="commit-sha">{c.sha}</code>
            </div>
          ))}
        </details>
      )}
      {error ? (
        <PaneState text={t("linesFailed")} error={error} onRetry={detail.retry} />
      ) : parsed ? (
        <Diff parsed={parsed} view={isOneSided(parsed) ? "join" : view} names={!oneFile} />
      ) : (
        <PaneState loading text={t("linesLoading")} />
      )}
    </Detail>
  );
}

/** The diff `detail` shows. */
export function DiffReader({
  groupId,
  back,
  detail,
  step,
}: {
  groupId: number;
  back: string;
  detail: ReturnType<typeof useLoadedDetail<OpenDiff, DiffText>>;
  step?: Step;
}) {
  const { t } = useTranslation("common");
  const open = detail.shown?.item;
  if (!open) return null;
  return (
    <DiffPage
      back={back}
      detail={detail}
      step={step}
      shows={open.key}
      title={open.title()}
      sub={open.sub()}
      commits={open.commits}
      oneFile={open.oneFile}
      more={
        // a paired computer's folders are not on this one
        open.reveal && inTauri && !isRemote(groupId)
          ? [
              {
                id: "reveal",
                label: isMac ? t("action.revealMac") : t("action.reveal"),
                icon: "folder",
                onSelect: () => void reveal(open.reveal!),
              },
            ]
          : []
      }
    />
  );
}
