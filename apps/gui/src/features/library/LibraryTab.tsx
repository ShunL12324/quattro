// The 资料 tab (design/js/pages/detail.js library): the group's library (documents the boss and the
// members keep beyond one card), by folder, each with its summary and who changed it last. A document
// opens rendered with its actions (edit, open, versions; delete under ⋯); writing, versions and
// deleting are dialogs. It lives on the computer that runs the group, so a paired computer's group
// works the same way.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import i18n from "../../i18n";
import { errorText, type LibraryDoc, type LibraryRead, type LibraryVersion } from "../../lib/api";
import { fileName, fileSize, fullTime, timeAgo } from "../../lib/format";
import { addToLibrary } from "../../lib/library";
import { openDownload } from "../../lib/reveal";
import { actions, EMPTY, useStore } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { confirmAction } from "../../ui/confirmAction";
import { Dialog } from "../../ui/Dialog";
import { Tally } from "../../ui/Status";
import { tip } from "../../ui/tooltip";
import { MarkdownBody } from "../chat/Markdown";
import { Detail } from "../panel/Detail";
import { Organizer } from "./Organizer";

const isMarkdown = (name: string) => /\.md$/i.test(name);
const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
/** A document's text without its frontmatter (summary, by): the reader shows those above it. */
const body = (text: string) => text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").trimStart();
const folderOf = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");

/** Who changed it last and when, as one line ("lead · 10分钟前"). */
function changedText(doc: LibraryDoc) {
  const when = timeAgo(doc.updated_at) ?? "";
  return doc.by ? i18n.t("library:changedBy", { by: doc.by, when }) : i18n.t("library:changed", { when });
}

/** Which dialog is open over the tab. */
type Sheet =
  | { kind: "new" }
  | { kind: "edit"; name: string }
  | { kind: "versions"; name: string }
  | { kind: "more"; name: string };

export function LibraryTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("library");
  const api = useStore((s) => s.api)!;
  const seq = useStore((s) => s.librarySeq[groupId] ?? 0);
  const wanted = useStore((s) => s.libraryOpen);
  const [docs, setDocs] = useState<LibraryDoc[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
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
  if (wanted && open !== wanted) setOpen(wanted);
  useEffect(() => {
    if (wanted) actions.libraryOpened();
  }, [wanted]);

  const back = useCallback(() => setOpen(null), []);
  const close = useCallback(() => setSheet(null), []);

  // a file from this computer, stored under its own name
  const addFile = async (file: File) => {
    try {
      const doc = await addToLibrary(api, groupId, file.name, file);
      setOpen(doc.name);
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

  const dialogs = sheet && (
    <>
      {sheet.kind === "new" && (
        <Editor groupId={groupId} name={null} onDone={(name) => (close(), name && setOpen(name))} />
      )}
      {sheet.kind === "edit" && <Editor groupId={groupId} name={sheet.name} onDone={close} />}
      {sheet.kind === "versions" && <Versions groupId={groupId} name={sheet.name} onClose={close} />}
      {sheet.kind === "more" && (
        <More
          groupId={groupId}
          name={sheet.name}
          onClose={close}
          onRemoved={() => (close(), back())}
          onMoved={(to) => (close(), setOpen(to))}
        />
      )}
    </>
  );

  if (organizing && docs) return <Organizer groupId={groupId} docs={docs} onBack={() => setOrganizing(false)} />;
  if (open)
    return (
      <>
        <DocView
          groupId={groupId}
          name={open}
          onBack={back}
          onEdit={() => setSheet({ kind: "edit", name: open })}
          onVersions={() => setSheet({ kind: "versions", name: open })}
          onMore={() => setSheet({ kind: "more", name: open })}
        />
        {dialogs}
      </>
    );

  const list = docs ?? EMPTY;
  const folders = new Map<string, LibraryDoc[]>();
  for (const d of list) folders.set(folderOf(d.name), [...(folders.get(folderOf(d.name)) ?? []), d]);
  // folders first (by name), then the documents at the top level
  const named = [...folders.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
  // a row: the name, who changed it and when on the same line, the summary on one line below; the
  // tooltip holds the whole path, summary and change
  const row = (d: LibraryDoc) => {
    const changed = changedText(d);
    return (
      <button
        key={d.name}
        type="button"
        className="document"
        {...tip([d.name, d.summary, changed].filter(Boolean).join("\n"))}
        onClick={() => setOpen(d.name)}
      >
        {isImage(d.name) ? (
          <span className="doc-preview">
            <img src={api.libraryRawUrl(groupId, d.name)} alt="" loading="lazy" />
          </span>
        ) : (
          <Icon name="file" />
        )}
        <span className="doc-heading line">
          <b className="fill clip">{fileName(d.name)}</b>
          <span className="meta clip">{timeAgo(d.updated_at)}</span>
        </span>
      </button>
    );
  };
  const create = () => setSheet({ kind: "new" });
  const pickFile = () => fileInput.current?.click();
  const picker = (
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
  );

  if (err) return <div className="err-msg">{errorText(err)}</div>;
  if (docs === null) return <div className="panel-quiet">{t("loading")}</div>;
  if (!list.length)
    return (
      <div className="library-empty stack">
        <Icon name="library" size={24} />
        <h3>{t("emptyTitle")}</h3>
        <div className="line wrap">
          <button type="button" className="btn mini" onClick={create}>
            <Icon name="plus" size={14} />
            {t("newShort")}
          </button>
          <button type="button" className="btn mini ghost" onClick={pickFile}>
            <Icon name="attach" size={14} />
            {t("addFile")}
          </button>
        </div>
        {picker}
        {dialogs}
      </div>
    );
  return (
    <div className="library-list listing stack" role="group" aria-label={t("listLabel", { count: list.length })}>
      <div className="library-actions line">
        <button
          type="button"
          className="btn mini ghost"
          title={t("newTitleCount", { count: list.length })}
          onClick={create}
        >
          <Icon name="plus" size={14} />
          {t("newShort")}
        </button>
        <span className="fill" />
        <Actions
          label={t("listActions")}
          items={[
            { id: "add", label: t("addFile"), icon: "attach", key: "A", onSelect: pickFile },
            { id: "organize", label: t("organize"), icon: "tasks", key: "O", onSelect: () => setOrganizing(true) },
          ]}
        />
        {picker}
      </div>
      {named.map((folder) => (
        <details key={folder} className="library-folder" open>
          <summary className="line" title={folder}>
            <Icon name="folder" />
            <span className="clip">{folder}</span>
            <Tally count={folders.get(folder)!.length} />
            <span className="fill" />
            <Icon name="chevron-right" size={14} />
          </summary>
          <div className="stack listing">{folders.get(folder)!.map(row)}</div>
        </details>
      ))}
      {(folders.get("") ?? []).map(row)}
      {dialogs}
    </div>
  );
}

/** One document: rendered (Markdown), shown (image) or offered to open, with its actions. */
function DocView({
  groupId,
  name,
  onBack,
  onEdit,
  onVersions,
  onMore,
}: {
  groupId: number;
  name: string;
  onBack: () => void;
  onEdit: () => void;
  onVersions: () => void;
  onMore: () => void;
}) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  const seq = useStore((s) => s.librarySeq[groupId] ?? 0);
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY);
  const names = useStore((s) => s.members[groupId] ?? EMPTY);
  const [doc, setDoc] = useState<LibraryRead | { error: unknown } | null>(null);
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

  const ready = doc && !("error" in doc) ? doc : null;
  const openIt = () => void openDownload(api.libraryRawUrl(groupId, name), fileName(name));
  // the document's actions sit in the top bar; its path, who changed it, when and its size under it
  return (
    <Detail
      className="doc-reader"
      back={t("back")}
      onBack={onBack}
      title={name}
      sub={ready && `${changedText(ready)} · ${fileSize(ready.size)}`}
      tools={
        ready && (
          <>
            {isMarkdown(name) && ready.text !== null ? (
              <button type="button" className="btn mini ghost" onClick={onEdit}>
                <Icon name="edit" size={14} />
                {t("edit")}
              </button>
            ) : (
              <button type="button" className="btn mini ghost" onClick={openIt}>
                <Icon name="external" size={14} />
                {t("open")}
              </button>
            )}
            <Actions
              label={t("docActions")}
              items={[
                ...(isMarkdown(name) && ready.text !== null
                  ? [{ id: "open", label: t("open"), icon: "external", key: "O", onSelect: openIt }]
                  : []),
                { id: "versions", label: t("versionsLong"), icon: "clock", key: "V", onSelect: onVersions },
                { id: "more", label: t("moveOrDelete"), icon: "more", key: "M", onSelect: onMore },
              ]}
            />
          </>
        )
      }
    >
      {doc === null ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : "error" in doc ? (
        <div className="err-msg">{errorText(doc.error)}</div>
      ) : isImage(name) ? (
        <img className="doc-image" src={api.libraryRawUrl(groupId, name)} alt={name} />
      ) : doc.text === null ? (
        <div className="panel-quiet">{t(doc.too_large ? "tooLarge" : "noPreview")}</div>
      ) : isMarkdown(name) ? (
        <div className="doc-text">
          <MarkdownBody text={body(doc.text)} names={new Set(names.map((m) => m.name))} cards={cards} />
        </div>
      ) : (
        <pre className="file-text">{doc.text}</pre>
      )}
    </Detail>
  );
}

/** 资料操作: moving or renaming a document (its path, saved on its own), then deleting it (confirmed). */
function More({
  groupId,
  name,
  onClose,
  onRemoved,
  onMoved,
}: {
  groupId: number;
  name: string;
  onClose: () => void;
  onRemoved: () => void;
  onMoved: (to: string) => void;
}) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  const [path, setPath] = useState(name);
  const [busy, setBusy] = useState(false);
  // a new name without an extension keeps the document's own
  const ext = /\.[^./]+$/.exec(name)?.[0] ?? "";
  const clean = path.trim().replace(/^\/+|\/+$/g, "");
  const to = clean && !/\.[^./]+$/.test(clean.split("/").pop()!) ? clean + ext : clean;
  const move = async () => {
    if (!to || to === name || busy) return;
    setBusy(true);
    try {
      await api.libraryBatch(groupId, { ops: [{ op: "move", from: name, to }] });
      onMoved(to);
    } catch (e) {
      // the typed path stays, so a taken name can be changed and saved again
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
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
      onRemoved();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  return (
    <Dialog title={t("moreTitle")} onClose={onClose}>
      <div className="doc-move">
        <label className="field">
          <span className="label">{t("moveOrRename")}</span>
          <input
            className="input input--mono"
            value={path}
            spellCheck={false}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void move()}
          />
        </label>
        <button type="button" className="btn" disabled={!to || to === name || busy} onClick={() => void move()}>
          {t("save")}
        </button>
      </div>
      <button type="button" className="btn destructive" onClick={() => void remove()}>
        <Icon name="trash" />
        {t("remove")}
      </button>
    </Dialog>
  );
}

/** 版本记录: the current version, then the earlier ones, each restorable (after a confirmation). */
function Versions({ groupId, name, onClose }: { groupId: number; name: string; onClose: () => void }) {
  const { t } = useTranslation("library");
  const api = useStore((s) => s.api)!;
  const [versions, setVersions] = useState<LibraryVersion[] | { error: unknown } | null>(null);
  useEffect(() => {
    let live = true;
    api.libraryVersions(groupId, name).then(
      (v) => live && setVersions(v),
      (e) => live && setVersions({ error: e }),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, name]);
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
      onClose();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  return (
    <Dialog title={t("versionsTitle")} onClose={onClose}>
      {versions === null ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : "error" in versions ? (
        <div className="err-msg">{errorText(versions.error)}</div>
      ) : !versions.length ? (
        <div className="panel-quiet">{t("noVersions")}</div>
      ) : (
        <div className="doc-versions">
          {versions.map((v) => (
            <div key={v.id} className="doc-version">
              <span className="fill" title={fullTime(v.saved_at)}>
                {timeAgo(v.saved_at) ?? v.saved_at}
                <small> · {fileSize(v.size)}</small>
              </span>
              <button type="button" className="btn mini" onClick={() => void restore(v)}>
                <Icon name="retry" size={14} />
                {t("restore")}
              </button>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}

/** 新建资料 / 编辑资料: a new document (name, summary, Markdown) or a change to one (summary, Markdown). */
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
    <Dialog
      title={name === null ? t("newTitle") : t("editTitle")}
      onClose={() => onDone()}
      foot={
        <>
          <button type="button" className="btn ghost" onClick={() => onDone()}>
            {t("common:action.cancel")}
          </button>
          <button type="button" className="btn primary" disabled={!ok} onClick={() => void save()}>
            {t("save")}
          </button>
        </>
      }
    >
      <div className="doc-editor">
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
        <textarea
          className="input doc-textarea"
          aria-label={t("body")}
          placeholder={t("body")}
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
      </div>
    </Dialog>
  );
}
