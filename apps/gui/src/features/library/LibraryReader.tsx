// The document reader page: Markdown, image, plain text, or open-externally fallback, with version history.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { type LibraryDoc, type LibraryRead } from "../../lib/api";
import { fileName, fileSize } from "../../lib/format";
import { openDownload } from "../../lib/reveal";
import { actions, teamOf, useStore } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { PaneState } from "../../ui/PaneState";
import { Unfold } from "../../ui/Unfold";
import { MarkdownBody } from "../chat/Markdown";
import { Detail } from "../panel/Detail";
import { type Step } from "../panel/DetailPage";
import { changedText, folderOf, isImage, isMarkdown } from "./document";
import { Versions } from "./LibraryVersions";
import { withoutFrontmatter } from "./text";

/** Who changed a document and when (and its size, in the reader), with the member's portrait. */
function Byline({ groupId, doc, extra }: { groupId: number; doc: LibraryDoc; extra?: string }) {
  const members = useStore((s) => teamOf(s, groupId));
  const forms = useForms(members);
  const known = doc.by !== null && doc.by in forms;
  return (
    <span className="doc-byline line">
      {known && <Avatar form={forms[doc.by!]} seed={`${groupId}:${doc.by}`} size="sm" />}
      <span className="clip">{[changedText(doc), extra].filter(Boolean).join(" · ")}</span>
    </span>
  );
}

/** One document: rendered (Markdown), shown (image) or offered to open, with its actions. */
export function DocView({
  groupId,
  name,
  step,
  onBack,
  onEdit,
  onMore,
}: {
  groupId: number;
  name: string;
  /** Its place in the list, for ← → (the dialog stays open while it steps). */
  step?: Step;
  onBack: () => void;
  onEdit: () => void;
  onMore: () => void;
}) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  const seq = useStore((s) => s.librarySeq[groupId] ?? 0);
  const names = useStore((s) => teamOf(s, groupId));
  const [doc, setDoc] = useState<LibraryRead | { error: unknown } | null>(null);
  const [versions, setVersions] = useState(false);
  const [tries, setTries] = useState(0);
  // stepped to another document: start it afresh (one dialog for all, so it does not close between)
  const [shown, setShown] = useState(name);
  if (shown !== name) {
    setShown(name);
    setDoc(null);
    setVersions(false);
  }
  useEffect(() => {
    let live = true;
    api.libraryDoc(groupId, name).then(
      (d) => live && setDoc(d),
      (e) => live && setDoc({ error: e }),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, name, seq, tries]);

  const ready = doc && !("error" in doc) ? doc : null;
  const openIt = () => void openDownload(api.libraryRawUrl(groupId, name), fileName(name));
  const written = ready && isMarkdown(name) && ready.text !== null;
  const unseen = ready && !isImage(name) && ready.text === null;
  // what cannot be shown here has the button that opens it in its place, so the menu does not say it again
  return (
    <Detail
      className="doc-reader"
      step={step}
      shows={name}
      back={t("back")}
      onBack={onBack}
      title={fileName(name)}
      sub={
        ready && (
          <Byline
            groupId={groupId}
            doc={ready}
            extra={[fileSize(ready.size), folderOf(name)].filter(Boolean).join(" · ")}
          />
        )
      }
      tools={
        ready && (
          <>
            {written && (
              <button type="button" className="btn mini ghost" onClick={onEdit}>
                <Icon name="edit" size={14} />
                {t("edit")}
              </button>
            )}
            <Actions
              compact
              label={t("docActions")}
              items={[
                {
                  id: "versions",
                  label: t(versions ? "hideVersions" : "earlierVersions"),
                  icon: "history",
                  key: "V",
                  onSelect: () => setVersions((v) => !v),
                },
                ...(unseen
                  ? []
                  : [{ id: "open", label: t("openExternal"), icon: "external", key: "O", onSelect: openIt }]),
                { id: "more", label: t("moveOrDelete"), icon: "folder", key: "M", onSelect: onMore },
              ]}
            />
          </>
        )
      }
    >
      <Unfold open={versions && !!ready}>
        {ready && <Versions groupId={groupId} doc={ready} onRestored={() => setVersions(false)} />}
      </Unfold>
      {doc === null ? (
        <PaneState loading text={t("loading")} />
      ) : "error" in doc ? (
        <PaneState
          text={t("docFailed")}
          error={doc.error}
          onRetry={() => {
            setDoc(null);
            setTries((n) => n + 1);
          }}
        />
      ) : isImage(name) ? (
        <button
          type="button"
          className="doc-image-wrap"
          onClick={() =>
            actions.viewImages([{ src: api.libraryRawUrl(groupId, name), name: fileName(name), open: openIt }])
          }
        >
          <img className="doc-image" src={api.libraryRawUrl(groupId, name)} alt={name} />
        </button>
      ) : doc.text === null ? (
        <PaneState text={t(doc.too_large ? "tooLarge" : "noPreview")}>
          <button type="button" className="btn mini" onClick={openIt}>
            <Icon name="external" size={14} />
            {t("openExternal")}
          </button>
        </PaneState>
      ) : isMarkdown(name) ? (
        <div className="doc-text">
          <MarkdownBody text={withoutFrontmatter(doc.text)} names={new Set(names.map((m) => m.name))} />
        </div>
      ) : (
        <pre className="doc-plain">{doc.text}</pre>
      )}
    </Detail>
  );
}
