// The Knowledge tab: the project's documents (what the boss and the members keep beyond one task), by folder.
// Each row: the document's name and when it changed, its summary below; a field above narrows the list. A
// document opens as a page: who wrote it, when and its size under the name; its earlier versions unfold in
// place, each restorable. Writing and deleting are dialogs. It lives on the computer that runs the project, so
// a paired computer's project works the same way.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, type LibraryDoc } from "../../lib/api";
import { fileName, timeAgo } from "../../lib/format";
import { addToLibrary } from "../../lib/library";
import { openDownload } from "../../lib/reveal";
import { actions, EMPTY, useStore } from "../../lib/store";
import { type Action, Actions, ContextMenu } from "../../ui/Actions";
import { confirmAction } from "../../ui/confirmAction";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { KindIcon } from "../../ui/KindIcon";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { changedText, folderOf, isImage, isMarkdown } from "./document";
import { More } from "./LibraryDocActions";
import { Editor } from "./LibraryEditor";
import { DocView } from "./LibraryReader";
import { Organizer } from "./Organizer";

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
