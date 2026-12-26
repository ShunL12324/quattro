// A list, a tab or a page with nothing to show yet: it is being read, there is nothing, or reading it failed.
// One look for all of them, on the left edge of what will stand there.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { errorText } from "../lib/api";

export function PaneState({
  text,
  loading = false,
  error,
  onRetry,
  children,
}: {
  /** One sentence: what is being read, that there is nothing, or (with `error`) what did not work. */
  text: string;
  /** Shown only after a short moment, so that what is there at once does not flash. */
  loading?: boolean;
  /** Why it failed, as it was thrown: stands small below the sentence. */
  error?: unknown;
  /** Reads it again after a failure. */
  onRetry?: () => void;
  /** What can be done where there is nothing: a button, if the page already has one. */
  children?: ReactNode;
}) {
  const { t } = useTranslation("common");
  const failed = !loading && error !== undefined && error !== null;
  return (
    <div
      className="pane-state"
      data-state={loading ? "loading" : failed ? "failed" : "empty"}
      role={failed ? "alert" : "status"}
    >
      <p>{text}</p>
      {failed && <small>{errorText(error)}</small>}
      {failed && onRetry && (
        <button type="button" className="btn mini" onClick={onRetry}>
          {t("action.retry")}
        </button>
      )}
      {!loading && !failed && children}
    </div>
  );
}
