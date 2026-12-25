// An open diff over the place it was opened from, and the marks of a changed file and of a branch.
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { Icon } from "../../design";
import { type ChangeRoot, inTauri, isRemote } from "../../lib/api";
import { reveal } from "../../lib/reveal";
import { tip } from "../../ui/tooltip";
import { Detail } from "../panel/Detail";
import { type Step } from "../panel/DetailPage";
import { type useLoadedDetail } from "../panel/useLoadedDetail";
import { DiffView } from "./Diff";
import { aheadCount, type OpenDiff, statusOf } from "./files";

/** Read-only status summary for a branch/root, derived strictly from real git data. */
export function BranchStatus({ root }: { root: ChangeRoot }) {
  const { t } = useTranslation("changes");
  const hasConflict = root.files.some((f) => f.status === "U");
  if (hasConflict) {
    return (
      <span className="branch-status" data-merge="conflict">
        <Icon name="warning" size={14} />
        <span className="clip">{t("mergeStatus.conflict")}</span>
      </span>
    );
  }
  if (root.ahead.length > 0) {
    return (
      <span className="branch-status" data-merge="ahead">
        <Icon name="branch" size={14} />
        <span className="clip">{aheadCount(root, "ahead")}</span>
      </span>
    );
  }
  if (root.files.length > 0) {
    return (
      <span className="branch-status" data-merge="dirty">
        <Icon name="edit" size={14} />
        <span className="clip">{t("mergeStatus.uncommitted", { count: root.files.length })}</span>
      </span>
    );
  }
  return (
    <span className="branch-status" data-merge="clean">
      <Icon name="done" size={14} />
      <span className="clip">{t("allCommitted")}</span>
    </span>
  );
}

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

/** The diff `detail` shows. `root`: the repository or worktree it is from, while the list still has it. */
export function DiffReader({
  groupId,
  back,
  detail,
  step,
  root,
}: {
  groupId: number;
  back: string;
  detail: ReturnType<typeof useLoadedDetail<OpenDiff, string>>;
  step?: Step;
  root?: ChangeRoot;
}) {
  const { t } = useTranslation(["changes", "common"]);
  if (!detail.shown) return null;
  const { item: open, value: diff, error } = detail.shown;
  return (
    <Detail
      back={back}
      onBack={detail.close}
      wide
      step={step}
      shows={open.key}
      className="diff-reader"
      title={null}
      tools={
        diff ? (
          <button type="button" className="btn mini ghost" onClick={() => void navigator.clipboard.writeText(diff)}>
            <Icon name="copy" size={14} />
            {t("common:action.copy")}
          </button>
        ) : undefined
      }
      actions={
        open.reveal &&
        inTauri &&
        // a paired computer's folders are not on this one
        !isRemote(groupId) && (
          <button type="button" className="btn" onClick={() => reveal(open.reveal!)}>
            <Icon name="folder" />
            {isMac ? t("common:action.revealMac") : t("common:action.reveal")}
          </button>
        )
      }
    >
      <DiffView
        branch={open.branch}
        base={open.base}
        status={root ? <BranchStatus root={root} /> : undefined}
        title={open.title()}
        sub={open.sub()}
        filePath={open.filePath}
        commits={open.commits}
        aheadLabel={open.aheadLabel?.()}
        text={diff}
        error={error ?? null}
        onRetry={detail.retry}
      />
    </Detail>
  );
}
