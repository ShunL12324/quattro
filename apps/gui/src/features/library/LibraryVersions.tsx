// Earlier versions of a knowledge document, each restorable after confirmation.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { errorText, type LibraryRead, type LibraryVersion } from "../../lib/api";
import { fileSize, fullTime, timeAgo } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";

/** The earlier versions as the library kept them (when, size), each restorable after a confirmation. */
export function Versions({ groupId, doc, onRestored }: { groupId: number; doc: LibraryRead; onRestored: () => void }) {
  const { t } = useTranslation("library");
  const api = useStore((s) => s.api)!;
  const name = doc.name;
  const [versions, setVersions] = useState<LibraryVersion[] | { error: unknown } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    api.libraryVersions(groupId, name).then(
      (v) => live && setVersions(v),
      (e) => live && setVersions({ error: e }),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, name, tries]);
  const restore = async (v: LibraryVersion) => {
    if (
      !(await confirmAction({
        title: t("restoreTitle", { name }),
        body: t("restoreBody", { time: fullTime(v.saved_at) }),
        action: t("restore"),
      }))
    )
      return;
    try {
      await api.libraryRestore(groupId, name, v.id);
      onRestored();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  return (
    <div className="doc-versions" role="list" aria-label={t("earlierVersions")}>
      <h2>{t("earlierVersions")}</h2>
      {versions === null ? (
        <PaneState loading text={t("loading")} />
      ) : "error" in versions ? (
        <PaneState
          text={t("versionsFailed")}
          error={versions.error}
          onRetry={() => {
            setVersions(null);
            setTries((n) => n + 1);
          }}
        />
      ) : !versions.length ? (
        <PaneState text={t("noVersions")} />
      ) : (
        versions.map((v) => (
          <div key={v.id} className="doc-version" role="listitem">
            <span className="fill clip" {...tip(fullTime(v.saved_at))}>
              {timeAgo(v.saved_at) ?? v.saved_at}
              <small> · {fileSize(v.size)}</small>
            </span>
            <button type="button" className="btn mini ghost" onClick={() => void restore(v)}>
              {t("restore")}
            </button>
          </div>
        ))
      )}
    </div>
  );
}
