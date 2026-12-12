// The 资料 tab: the group's library (documents the boss and the members keep beyond one card), by
// folder with their summaries. A document opens rendered, with editing (plain Markdown), its earlier
// versions (restore one) and removing; new documents are written here or added from a file. It
// lives on the computer that runs the group, so a paired computer's group works the same way.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, type LibraryDoc, type LibraryRead, type LibraryVersion } from "../../lib/api";
import { fileName, fileSize, fullTime, timeAgo } from "../../lib/format";
import { addToLibrary } from "../../lib/library";
import { openDownload } from "../../lib/reveal";
import { actions, EMPTY, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { MarkdownBody } from "../chat/Markdown";
import { Detail } from "../panel/Detail";

type View = { kind: "list" } | { kind: "doc"; name: string } | { kind: "edit"; name: string | null };

const isMarkdown = (name: string) => /\.md$/i.test(name);
const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
const folderOf = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");

/** Who changed it and when, as one quiet line. */
function Changed({ doc }: { doc: LibraryDoc }) {
  const { t } = useTranslation("library");
  const when = timeAgo(doc.updated_at) ?? "";
  return (
    <span title={fullTime(doc.updated_at)}>
      {doc.by ? t("changedBy", { by: doc.by, when }) : t("changed", { when })}
    </span>
  );
}

export function LibraryTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("library");
  const api = useStore((s) => s.api)!;
  const seq = useStore((s) => s.librarySeq[groupId] ?? 0);
  const wanted = useStore((s) => s.libraryOpen);
  const [docs, setDocs] = useState<LibraryDoc[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [view, setView] = useState<View>({ kind: "list" });
  const fileInput = useRef<HTMLInputElement>(null);

  // read again whenever the library changes (anyone's edit shows at once)
  useEffect(() => {
    let live = true;
    api.library(groupId).then(
      (list) => live && (setDocs(list), setErr(null)),
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, seq]);
  // a `lib:` link in the chat: that document, then the request is done
  if (wanted && !(view.kind === "doc" && view.name === wanted)) setView({ kind: "doc", name: wanted });
  useEffect(() => {
    if (wanted) actions.libraryOpened();
  }, [wanted]);

  const back = useCallback(() => setView({ kind: "list" }), []);
  if (view.kind === "doc")
    return (
      <DocView
        groupId={groupId}
        name={view.name}
        onBack={back}
        onEdit={() => setView({ kind: "edit", name: view.name })}
      />
    );
  if (view.kind === "edit") {
    return (
      <Editor
        groupId={groupId}
        name={view.name}
        onDone={(name) =>
          setView(name ? { kind: "doc", name } : view.name ? { kind: "doc", name: view.name } : { kind: "list" })
        }
      />
    );
  }

  // a file from this computer, stored under its own name
  const addFile = async (file: File) => {
    try {
      const doc = await addToLibrary(api, groupId, file.name, file);
      setView({ kind: "doc", name: doc.name });
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

  const folders = new Map<string, LibraryDoc[]>();
  for (const d of docs ?? EMPTY) folders.set(folderOf(d.name), [...(folders.get(folderOf(d.name)) ?? []), d]);
  const order = [...folders.keys()].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));

  return (
    <div className="ptab-body lib">
      <div className="lib-tools">
        <button type="button" className="btn btn--sm" onClick={() => setView({ kind: "edit", name: null })}>
          <Icon name="plus" size={14} />
          {t("new")}
        </button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => fileInput.current?.click()}>
          <Icon name="attach" size={14} />
          {t("addFile")}
        </button>
        <input
          ref={fileInput}
          type="file"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void addFile(f);
          }}
        />
      </div>
      {err ? (
        <div className="err-msg">{errorText(err)}</div>
      ) : docs === null ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : !docs.length ? (
        <div className="panel-quiet">{t("empty")}</div>
      ) : (
        order.map((folder) => (
          <section key={folder} className="lib-folder">
            {folder && (
              <h5 className="lib-folder-name">
                <Icon name="folder" size={12} />
                {folder}
              </h5>
            )}
            {folders.get(folder)!.map((d) => (
              <button
                key={d.name}
                type="button"
                className="lib-row"
                onClick={() => setView({ kind: "doc", name: d.name })}
              >
                <span className="lib-row-name">{fileName(d.name)}</span>
                {d.summary && <span className="lib-row-sum">{d.summary}</span>}
                <span className="lib-row-meta">
                  <Changed doc={d} />
                </span>
              </button>
            ))}
          </section>
        ))
      )}
    </div>
  );
}

/** One document: rendered (Markdown), shown (image) or offered as a download, with its actions. */
function DocView({
  groupId,
  name,
  onBack,
  onEdit,
}: {
  groupId: number;
  name: string;
  onBack: () => void;
  onEdit: () => void;
}) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  const seq = useStore((s) => s.librarySeq[groupId] ?? 0);
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY);
  const names = useStore((s) => s.members[groupId] ?? EMPTY);
  const [doc, setDoc] = useState<LibraryRead | { error: unknown } | null>(null);
  const [versions, setVersions] = useState<LibraryVersion[] | null>(null);
  useEffect(() => {
    let live = true;
    api.libraryDoc(groupId, name).then(
      (d) => live && setDoc(d),
      (e) => live && setDoc({ error: e }),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, name, seq]);

  const showVersions = async () => {
    if (versions) return setVersions(null);
    try {
      setVersions(await api.libraryVersions(groupId, name));
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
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
      setVersions(null);
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  const remove = async () => {
    if (
      !(await confirmAction({
        title: t("removeTitle", { name }),
        body: t("removeBody"),
        action: t("common:action.delete"),
        danger: true,
      }))
    )
      return;
    try {
      await api.libraryRemove(groupId, name);
      onBack();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

  const ready = doc && !("error" in doc) ? doc : null;
  return (
    <Detail
      back={t("back")}
      onBack={onBack}
      title={<span className="mono">{name}</span>}
      sub={
        ready && (
          <>
            {ready.summary && <span>{ready.summary} · </span>}
            <Changed doc={ready} />
          </>
        )
      }
      tools={
        ready && (
          <>
            {isMarkdown(name) && ready.text !== null && (
              <button type="button" className="btn btn--sm btn--ghost" onClick={onEdit}>
                <Icon name="edit" size={14} />
                {t("edit")}
              </button>
            )}
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={() => void openDownload(api.libraryRawUrl(groupId, name), fileName(name))}
            >
              <Icon name="external" size={14} />
              {t("open")}
            </button>
            <button
              type="button"
              className={`btn btn--sm btn--ghost ${versions ? "on" : ""}`}
              onClick={() => void showVersions()}
            >
              <Icon name="clock" size={14} />
              {t("versions")}
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              title={t("common:action.delete")}
              onClick={() => void remove()}
            >
              <Icon name="trash" size={14} />
            </button>
          </>
        )
      }
    >
      {versions && (
        <div className="lib-versions">
          {!versions.length ? (
            <div className="panel-quiet">{t("noVersions")}</div>
          ) : (
            versions.map((v) => (
              <div key={v.id} className="lib-version">
                <span title={fullTime(v.saved_at)}>{timeAgo(v.saved_at) ?? v.saved_at}</span>
                <span className="t4">{fileSize(v.size)}</span>
                <span className="grow" />
                <button type="button" className="btn btn--sm btn--ghost" onClick={() => void restore(v)}>
                  {t("restore")}
                </button>
              </div>
            ))
          )}
        </div>
      )}
      {doc === null ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : "error" in doc ? (
        <div className="err-msg">{errorText(doc.error)}</div>
      ) : isImage(name) ? (
        <img className="lib-image" src={api.libraryRawUrl(groupId, name)} alt={name} />
      ) : doc.text === null ? (
        <div className="panel-quiet">{t(doc.too_large ? "tooLarge" : "noPreview")}</div>
      ) : isMarkdown(name) ? (
        <div className="lib-doc">
          <MarkdownBody text={doc.text} names={new Set(names.map((m) => m.name))} cards={cards} />
        </div>
      ) : (
        <pre className="code-view lib-text">{doc.text}</pre>
      )}
    </Detail>
  );
}

/** Writing a document: a new one (name, summary, text) or a change to one (summary, text). */
function Editor({ groupId, name, onDone }: { groupId: number; name: string | null; onDone: (name?: string) => void }) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  const [newName, setNewName] = useState("");
  const [summary, setSummary] = useState("");
  const [text, setText] = useState("");
  const [loaded, setLoaded] = useState(name === null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (name === null) return;
    let live = true;
    api.libraryDoc(groupId, name).then(
      (d) => {
        if (!live) return;
        setSummary(d.summary);
        setText(d.text ?? "");
        setLoaded(true);
      },
      (e) => actions.fail(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, name]);

  const target = name ?? newName.trim();
  const ok = loaded && !!target && !!summary.trim() && !busy;
  const save = async () => {
    if (!ok) return;
    setBusy(true);
    try {
      const doc = await api.libraryWrite(groupId, target, new Blob([text], { type: "text/markdown" }), {
        mode: name === null ? "add" : "put",
        summary: summary.trim(),
      });
      onDone(doc.name);
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Detail
      back={t("common:action.cancel")}
      onBack={() => onDone()}
      title={name ? <span className="mono">{name}</span> : t("newTitle")}
      tools={
        <button type="button" className="btn btn--sm btn--primary" disabled={!ok} onClick={() => void save()}>
          {t("save")}
        </button>
      }
    >
      <div className="lib-editor">
        {name === null && (
          <label className="field">
            <span className="label">{t("name")}</span>
            <input
              className="input input--mono"
              value={newName}
              placeholder={t("nameHint")}
              spellCheck={false}
              onChange={(e) => setNewName(e.target.value)}
            />
          </label>
        )}
        <label className="field">
          <span className="label">{t("summary")}</span>
          <input
            className="input"
            value={summary}
            placeholder={t("summaryHint")}
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
        <label className="field lib-body-field">
          <span className="label">{t("body")}</span>
          <textarea
            className="input lib-textarea"
            value={text}
            spellCheck={false}
            disabled={!loaded}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void save();
              }
            }}
          />
        </label>
      </div>
    </Detail>
  );
}
