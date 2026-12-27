// The Knowledge tab: the project's documents (what the boss and the members keep beyond one task), by folder.
// Each row: the document's name and when it changed, its summary below; a field above narrows the list. A
// document opens as a page: who wrote it, when and its size under the name; its earlier versions unfold in
// place, each restorable. Writing and deleting are dialogs. It lives on the computer that runs the project, so
// a paired computer's project works the same way.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import i18n from "../../i18n";
import { errorText, type LibraryDoc, type LibraryRead, type LibraryVersion } from "../../lib/api";
import { fileName, fileSize, fullTime, timeAgo } from "../../lib/format";
import { addToLibrary } from "../../lib/library";
import { openDownload } from "../../lib/reveal";
import { actions, EMPTY, teamOf, useStore } from "../../lib/store";
import { type Action, Actions, ContextMenu } from "../../ui/Actions";
import { confirmAction } from "../../ui/confirmAction";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { Dialog } from "../../ui/Dialog";
import { useKept } from "../../ui/kept";
import { KindIcon } from "../../ui/KindIcon";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { MarkdownBody } from "../chat/Markdown";
import { Detail } from "../panel/Detail";
import { type Step } from "../panel/DetailPage";
import { Organizer } from "./Organizer";
import { withoutFrontmatter } from "./text";

const isMarkdown = (name: string) => /\.md$/i.test(name);
const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
const folderOf = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");

/** Who changed it last and when, as one line ("lead · 10分钟前"). */
function changedText(doc: LibraryDoc) {
  const when = timeAgo(doc.updated_at) ?? "";
  return doc.by ? i18n.t("library:changedBy", { by: doc.by, when }) : i18n.t("library:changed", { when });
}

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

/** Which dialog is open over the tab. */
type Sheet = { kind: "new" } | { kind: "edit"; name: string } | { kind: "more"; name: string };

export function LibraryTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  const seq = useStore((s) => s.librarySeq[groupId] ?? 0);
  const wanted = useStore((s) => s.libraryOpen);
  const [docs, setDocs] = useState<LibraryDoc[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [tries, setTries] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [filter, setFilter] = useState("");
  const [docMenu, setDocMenu] = useState<{
    doc: LibraryDoc;
    pos: { x: number; y: number };
    returnEl: HTMLButtonElement | null;
  } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // read again whenever the library changes (anyone's edit shows at once); if the open doc was
  // moved or deleted (e.g. via Organizer), close the reader so it doesn't show "not found"
  useEffect(() => {
    let live = true;
    api.library(groupId).then(
      (list) => {
        if (!live) return;
        setDocs(list);
        setErr(null);
        setOpen((cur) => (cur && !list.some((d) => d.name === cur) ? null : cur));
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, seq, tries]);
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

  const all = docs ?? EMPTY;
  // the field above narrows the list by name, summary or who changed it
  const words = filter.trim().toLowerCase();
  const list = words
    ? all.filter((d) => [d.name, d.summary, d.by ?? ""].some((v) => v.toLowerCase().includes(words)))
    : all;
  const folders = new Map<string, LibraryDoc[]>();
  for (const d of list) folders.set(folderOf(d.name), [...(folders.get(folderOf(d.name)) ?? []), d]);
  // folders first (by name), then the documents at the top level
  const named = [...folders.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
  // the documents in the list's order, for ← → in the open one
  const order = [...named.flatMap((f) => folders.get(f) ?? []), ...(folders.get("") ?? [])].map((d) => d.name);
  const at = open ? order.indexOf(open) : -1;
  const step =
    at < 0
      ? undefined
      : {
          at: at + 1,
          of: order.length,
          prev: at > 0 ? () => setOpen(order[at - 1]) : undefined,
          next: at < order.length - 1 ? () => setOpen(order[at + 1]) : undefined,
        };
  const reader = open && (
    <DocView
      groupId={groupId}
      name={open}
      step={step}
      onBack={back}
      onEdit={() => setSheet({ kind: "edit", name: open })}
      onMore={() => setSheet({ kind: "more", name: open })}
    />
  );
  const removeDoc = async (name: string) => {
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
      if (open === name) setOpen(null);
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

  // a row: the name and when it changed, then what it holds (who wrote it, where nobody said); the tip holds the
  // whole path and summary
  const row = (d: LibraryDoc) => (
    <button
      key={d.name}
      type="button"
      className="document"
      aria-current={open === d.name || undefined}
      {...tip([d.name, d.summary].filter(Boolean).join("\n"))}
      onClick={() => setOpen(d.name)}
      onContextMenu={(e) => {
        e.preventDefault();
        setDocMenu({ doc: d, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
      }}
      onKeyDown={(e) => {
        if (!isContextMenuKey(e)) return;
        e.preventDefault();
        setDocMenu({ doc: d, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
      }}
    >
      {isImage(d.name) ? (
        <span className="doc-preview">
          <img src={api.libraryRawUrl(groupId, d.name)} alt="" loading="lazy" />
        </span>
      ) : (
        <KindIcon name={d.name} />
      )}
      <span className="doc-heading line">
        <b className="doc-title clip">{fileName(d.name)}</b>
        <small className="doc-when">{timeAgo(d.updated_at)}</small>
      </span>
      <span className="doc-summary clip">{d.summary || d.by || changedText(d)}</span>
    </button>
  );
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

  if (err)
    return (
      <>
        <PaneState text={t("readFailed")} error={err} onRetry={() => (setErr(null), setTries((n) => n + 1))} />
        {reader}
        {dialogs}
      </>
    );
  if (docs === null)
    return (
      <>
        <PaneState loading text={t("loading")} />
        {reader}
        {dialogs}
      </>
    );
  if (!all.length)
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
        {reader}
        {dialogs}
      </div>
    );
  return (
    <div className="library-list listing stack" role="group" aria-label={t("listLabel", { count: all.length })}>
      <div className="library-actions line">
        <label className="library-filter line fill">
          <Icon name="search" size={14} />
          <input
            className="fill"
            value={filter}
            placeholder={t("filter")}
            aria-label={t("filter")}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && filter && (e.preventDefault(), e.stopPropagation(), setFilter(""))}
          />
        </label>
        <button type="button" className="btn mini ghost" onClick={create}>
          <Icon name="plus" size={14} />
          {t("newShort")}
        </button>
        <Actions
          compact
          label={t("listActions")}
          items={[
            { id: "organize", label: t("organize"), icon: "folder", key: "O", onSelect: () => setOrganizing(true) },
            { id: "add", label: t("addFile"), icon: "attach", key: "A", onSelect: pickFile },
          ]}
        />
        {picker}
      </div>
      {!list.length && <PaneState text={t("noMatch")} />}
      {named.map((folder) => (
        <details key={folder} className="library-folder" open>
          <summary className="line" {...tip(folder, { clipped: true })}>
            <Icon name="folder" />
            <span className="clip">{folder}</span>
            <span className="board-count">{folders.get(folder)!.length}</span>
            <span className="fill" />
            <Icon name="chevron-right" size={14} />
          </summary>
          <div className="stack listing">{folders.get(folder)!.map(row)}</div>
        </details>
      ))}
      {(folders.get("") ?? []).map(row)}
      {docMenu &&
        (() => {
          const d = docMenu.doc;
          const items: Action[] = [
            { id: "open", label: t("open"), icon: "book", onSelect: () => setOpen(d.name) },
            ...(isMarkdown(d.name)
              ? [
                  {
                    id: "edit",
                    label: t("edit"),
                    icon: "edit",
                    onSelect: () => setSheet({ kind: "edit", name: d.name }),
                  },
                ]
              : []),
            {
              id: "external",
              label: t("openExternal"),
              icon: "external",
              onSelect: () => void openDownload(api.libraryRawUrl(groupId, d.name), fileName(d.name)),
            },
            {
              id: "copy-link",
              label: t("copyLink"),
              icon: "link",
              onSelect: () =>
                void navigator.clipboard.writeText(`lib:${d.name}`).catch((e) => actions.fail(errorText(e))),
            },
            {
              id: "move",
              label: t("moveOrRename"),
              icon: "folder",
              separatorBefore: true,
              onSelect: () => setSheet({ kind: "more", name: d.name }),
            },
            {
              id: "delete",
              label: t("common:action.delete"),
              icon: "trash",
              destructive: true,
              onSelect: () => void removeDoc(d.name),
            },
          ];
          return (
            <ContextMenu
              label={t("docActions")}
              items={items}
              pos={docMenu.pos}
              onClose={(refocus) => {
                const targetEl = docMenu.returnEl;
                setDocMenu(null);
                if (refocus) targetEl?.focus({ preventScroll: true });
              }}
            />
          );
        })()}
      {reader}
      {dialogs}
    </div>
  );
}

/** One document: rendered (Markdown), shown (image) or offered to open, with its actions. */
function DocView({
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
          <span className="lbl">{t("moveOrRename")}</span>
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

/** The earlier versions as the library kept them (when, size), each restorable after a confirmation. */
function Versions({ groupId, doc, onRestored }: { groupId: number; doc: LibraryRead; onRestored: () => void }) {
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

/** 新建资料 / 编辑资料: a new document (name, summary, Markdown) or a change to one (summary, Markdown). */
function Editor({ groupId, name, onDone }: { groupId: number; name: string | null; onDone: (name?: string) => void }) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  // (`from`: the document as it was when the writing began)
  const empty = { newName: "", summary: "", text: "", from: null as { summary: string; text: string } | null };
  const [form, setForm] = useKept(`doc:${groupId}:${name ?? ""}`, empty);
  const { newName, summary, text } = form;
  const write = (part: Partial<typeof form>) => setForm({ ...form, ...part }, true);
  const [overtaken, setOvertaken] = useState(false);
  const [loaded, setLoaded] = useState(name === null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (name === null) return;
    let live = true;
    api.libraryDoc(groupId, name).then(
      (d) => {
        if (!live) return;
        const now = { summary: d.summary, text: d.text ?? "" };
        if (!form.from) setForm({ ...empty, ...now, from: now }, false);
        else setOvertaken(form.from.summary !== now.summary || form.from.text !== now.text);
        setLoadErr(null);
        setLoaded(true);
      },
      (e) => {
        if (!live) return;
        setLoadErr(e);
      },
    );
    return () => {
      live = false;
    };
  }, [api, groupId, name, tries]);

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
      setForm(empty, false);
      onDone(doc.name);
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      name="document"
      width={760}
      title={name === null ? t("newTitle") : fileName(name)}
      onClose={() => onDone()}
      foot={
        <>
          <button type="button" className="btn ghost" onClick={() => (setForm(empty, false), onDone())}>
            {t("common:action.cancel")}
          </button>
          <button type="button" className="btn primary" disabled={!ok} onClick={() => void save()}>
            {t("save")}
          </button>
        </>
      }
    >
      {loadErr !== null ? (
        <PaneState
          text={t("docFailed")}
          error={loadErr}
          onRetry={() => {
            setLoadErr(null);
            setTries((n) => n + 1);
          }}
        />
      ) : (
        <div className="doc-editor">
          {name === null && (
            <label className="field">
              <span className="lbl">{t("name")}</span>
              <input
                className="input input--mono"
                value={newName}
                placeholder={t("nameHint")}
                spellCheck={false}
                onChange={(e) => write({ newName: e.target.value })}
              />
            </label>
          )}
          <label className="field">
            <span className="lbl">{t("summary")}</span>
            <input
              className="input"
              value={summary}
              placeholder={t("summaryHint")}
              // (not disabled: the dialog gives it the focus as it opens, before the text is there)
              readOnly={!loaded}
              onChange={(e) => write({ summary: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="lbl">{t("body")}</span>
            <textarea
              className="input doc-textarea"
              value={text}
              spellCheck={false}
              disabled={!loaded}
              onChange={(e) => write({ text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void save();
                }
              }}
            />
          </label>
          {overtaken && <p className="edit-overtaken">{t("overtaken")}</p>}
        </div>
      )}
    </Dialog>
  );
}
