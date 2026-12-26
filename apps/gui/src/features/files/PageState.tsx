// A list or a page of the side panel that has nothing to show: it is being read, it is empty, or reading it
// failed. One sentence at the page's own left edge; a failure adds what the computer said and a way to try again.
import { useTranslation } from "react-i18next";

import { errorText } from "../../lib/api";

export function PageState({
  text,
  loading = false,
  error,
  onRetry,
}: {
  text: string;
  loading?: boolean;
  /** What went wrong; `text` then says what could not be done. */
  error?: unknown;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const failed = error !== undefined && error !== null;
  return (
    <div
      className="page-state"
      data-state={failed ? "failed" : loading ? "loading" : "empty"}
      role={failed ? "alert" : "status"}
    >
      <p>{text}</p>
      {failed && <small>{errorText(error)}</small>}
      {failed && onRetry && (
        <button type="button" className="btn mini" onClick={onRetry}>
          {t("action.retry")}
        </button>
      )}
    </div>
  );
}
