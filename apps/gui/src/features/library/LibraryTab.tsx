// The Knowledge window: the project's documents (what the boss and the members keep beyond one task), by folder.
// Each row: the document's name and when it changed, its summary below; a field above narrows the list. The open
// document stands beside it: who wrote it, when and its size under the name; its earlier versions unfold in
// place, each restorable. Writing and deleting are dialogs. It lives on the computer that runs the project, so
// a paired computer's project works the same way.
import { type TFunction } from "i18next";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Api, errorText, type LibraryDoc } from "../../lib/api";
import { fileName, timeAgo } from "../../lib/format";
import { addToLibrary } from "../../lib/library";
import { openDownload } from "../../lib/reveal";
import { actions, EMPTY, useStore } from "../../lib/store";
import { type Action, Actions, ContextMenu } from "../../ui/Actions";
import { confirmAction } from "../../ui/confirmAction";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { KindIcon } from "../../ui/KindIcon";
import { Pane } from "../../ui/Pane";
import { PaneState } from "../../ui/PaneState";
import { PlaceColumns } from "../../ui/PlaceWindow";
import { tip } from "../../ui/tooltip";
import { changedText, folderOf, isImage, isMarkdown } from "./document";
import { More } from "./LibraryDocActions";
import { Editor } from "./LibraryEditor";
import { DocView } from "./LibraryReader";
import { Organizer } from "./Organizer";

/** Which dialog is open over the tab. */
type Sheet = { kind: "new" } | { kind: "edit"; name: string } | { kind: "more"; name: string };

interface DocMenuState {
  doc: LibraryDoc;
  pos: { x: number; y: number };
  returnEl: HTMLButtonElement | null;
}

/** The project's documents, read again whenever they change: anyone's edit shows at once. */
function useDocuments(groupId: number, onRead: (docs: LibraryDoc[]) => void) {
  const api = useStore((s) => s.api)!;
  const seq = useStore((s) => s.librarySeq[groupId] ?? 0);
  const [docs, setDocs] = useState<LibraryDoc[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [tries, setTries] = useState(0);
  const told = useEffectEvent(onRead);
  useEffect(() => {
    let live = true;
    api.library(groupId).then(
      (list) => {
        if (!live) return;
        setDocs(list);
        setErr(null);
        told(list);
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, seq, tries]);
  return { docs, err, retry: () => (setErr(null), setTries((n) => n + 1)) };
}

export function LibraryTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["library", "common", "panel"]);
  const api = useStore((s) => s.api)!;
  const wanted = useStore((s) => s.libraryOpen);
  // (none asked for: the first one of the list)
  const [asked, setAsked] = useState<string | null>(null);
  // a document that is gone is not asked for any more
  const { docs, err, retry } = useDocuments(groupId, (list) =>
    setAsked((cur) => (cur && !list.some((d) => d.name === cur) ? null : cur)),
  );
  const [organizing, setOrganizing] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [filter, setFilter] = useState("");
  const [docMenu, setDocMenu] = useState<DocMenuState | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // a `lib:` link in the chat: that document, then the request is done
  if (wanted && asked !== wanted) setAsked(wanted);
  useEffect(() => {
    if (wanted) actions.libraryOpened();
  }, [wanted]);

  const close = () => setSheet(null);

  // a file from this computer, stored under its own name
  const addFile = async (file: File) => {
    try {
      const doc = await addToLibrary(api, groupId, file.name, file);
      setAsked(doc.name);
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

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
      setAsked((cur) => (cur === name ? null : cur));
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

  if (organizing && docs) return <Organizer groupId={groupId} docs={docs} onBack={() => setOrganizing(false)} />;

  const all = docs ?? EMPTY;
  const { list, folders, named, order } = groupDocsByFolder(all, filter);
  const open = asked ?? order[0] ?? null;
  const at = order.indexOf(open ?? "");
  const step =
    at < 0
      ? undefined
      : {
          at: at + 1,
          of: order.length,
          prev: at > 0 ? () => setAsked(order[at - 1]) : undefined,
          next: at < order.length - 1 ? () => setAsked(order[at + 1]) : undefined,
        };
  const reader = open && (
    <DocView
      groupId={groupId}
      name={open}
      step={step}
      onEdit={() => setSheet({ kind: "edit", name: open })}
      onMore={() => setSheet({ kind: "more", name: open })}
    />
  );
  const dialogs = (
    <LibraryDialogs
      groupId={groupId}
      sheet={sheet}
      onClose={close}
      onOpen={setAsked}
      onRemoved={() => setAsked(null)}
    />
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

  if (err) {
    return (
      <>
        <Pane label={t("panel:tabs.library")}>
          <PaneState text={t("readFailed")} error={err} onRetry={retry} />
        </Pane>
        {dialogs}
      </>
    );
  }
  if (docs === null) {
    return (
      <>
        <Pane label={t("panel:tabs.library")}>
          <PaneState loading text={t("loading")} />
        </Pane>
        {dialogs}
      </>
    );
  }
  if (!all.length) {
    return <LibraryEmpty onCreate={create} onPickFile={pickFile} picker={picker} dialogs={dialogs} />;
  }

  const rows = (
    <LibraryList
      groupId={groupId}
      api={api}
      allCount={all.length}
      list={list}
      folders={folders}
      named={named}
      filter={filter}
      open={open}
      docMenu={docMenu}
      picker={picker}
      onFilterChange={setFilter}
      onCreate={create}
      onOrganize={() => setOrganizing(true)}
      onPickFile={pickFile}
      onOpen={setAsked}
      onMenu={setDocMenu}
      onEdit={(name) => setSheet({ kind: "edit", name })}
      onMove={(name) => setSheet({ kind: "more", name })}
      onRemove={(name) => void removeDoc(name)}
    />
  );
  return (
    <>
      <PlaceColumns list={rows} reader={reader} />
      {dialogs}
    </>
  );
}

function LibraryList({
  groupId,
  api,
  allCount,
  list,
  folders,
  named,
  filter,
  open,
  docMenu,
  picker,
  onFilterChange,
  onCreate,
  onOrganize,
  onPickFile,
  onOpen,
  onMenu,
  onEdit,
  onMove,
  onRemove,
}: {
  groupId: number;
  api: Api;
  allCount: number;
  list: readonly LibraryDoc[];
  folders: ReadonlyMap<string, LibraryDoc[]>;
  named: readonly string[];
  filter: string;
  open: string | null;
  docMenu: DocMenuState | null;
  picker: ReactNode;
  onFilterChange: (value: string) => void;
  onCreate: () => void;
  onOrganize: () => void;
  onPickFile: () => void;
  onOpen: (name: string) => void;
  onMenu: (menu: DocMenuState | null) => void;
  onEdit: (name: string) => void;
  onMove: (name: string) => void;
  onRemove: (name: string) => void;
}) {
  const { t } = useTranslation(["library", "common"]);
  return (
    <div className="library-list listing">
      <div className="library-actions line">
        <label className="library-filter line fill">
          <Icon name="search" size={14} />
          <input
            className="fill"
            value={filter}
            placeholder={t("filter")}
            aria-label={t("filter")}
            onChange={(e) => onFilterChange(e.target.value)}
            onKeyDown={(e) =>
              e.key === "Escape" && filter && (e.preventDefault(), e.stopPropagation(), onFilterChange(""))
            }
          />
        </label>
        <button type="button" className="btn mini ghost" onClick={onCreate}>
          <Icon name="plus" size={14} />
          {t("newShort")}
        </button>
        <Actions
          compact
          label={t("listActions")}
          items={[
            { id: "organize", label: t("organize"), icon: "folder", key: "O", onSelect: onOrganize },
            { id: "add", label: t("addFile"), icon: "attach", key: "A", onSelect: onPickFile },
          ]}
        />
        {picker}
      </div>
      <Pane label={t("listLabel", { count: allCount })}>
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
            <div className="stack listing">
              {folders.get(folder)!.map((d) => (
                <LibraryRow
                  key={d.name}
                  groupId={groupId}
                  doc={d}
                  api={api}
                  open={open}
                  onOpen={onOpen}
                  onMenu={onMenu}
                />
              ))}
            </div>
          </details>
        ))}
        {(folders.get("") ?? []).map((d) => (
          <LibraryRow key={d.name} groupId={groupId} doc={d} api={api} open={open} onOpen={onOpen} onMenu={onMenu} />
        ))}
      </Pane>
      {docMenu && (
        <ContextMenu
          label={t("docActions")}
          items={buildDocMenu({
            doc: docMenu.doc,
            groupId,
            api,
            t,
            onOpen,
            onEdit,
            onMove,
            onRemove,
          })}
          pos={docMenu.pos}
          onClose={(refocus) => {
            const targetEl = docMenu.returnEl;
            onMenu(null);
            if (refocus) targetEl?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

function groupDocsByFolder(all: readonly LibraryDoc[], filter: string) {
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
  return { list, folders, named, order };
}

function LibraryDialogs({
  groupId,
  sheet,
  onClose,
  onOpen,
  onRemoved,
}: {
  groupId: number;
  sheet: Sheet | null;
  onClose: () => void;
  onOpen: (name: string) => void;
  onRemoved: () => void;
}) {
  if (!sheet) return null;
  return (
    <>
      {sheet.kind === "new" && (
        <Editor groupId={groupId} name={null} onDone={(name) => (onClose(), name && onOpen(name))} />
      )}
      {sheet.kind === "edit" && <Editor groupId={groupId} name={sheet.name} onDone={onClose} />}
      {sheet.kind === "more" && (
        <More
          groupId={groupId}
          name={sheet.name}
          onClose={onClose}
          onRemoved={() => (onClose(), onRemoved())}
          onMoved={(to) => (onClose(), onOpen(to))}
        />
      )}
    </>
  );
}

function LibraryEmpty({
  onCreate,
  onPickFile,
  picker,
  dialogs,
}: {
  onCreate: () => void;
  onPickFile: () => void;
  picker: ReactNode;
  dialogs: ReactNode;
}) {
  const { t } = useTranslation("library");
  return (
    <div className="library-empty stack">
      <Icon name="library" size={24} />
      <h3>{t("emptyTitle")}</h3>
      <div className="line wrap">
        <button type="button" className="btn mini" onClick={onCreate}>
          <Icon name="plus" size={14} />
          {t("newShort")}
        </button>
        <button type="button" className="btn mini ghost" onClick={onPickFile}>
          <Icon name="attach" size={14} />
          {t("addFile")}
        </button>
      </div>
      {picker}
      {dialogs}
    </div>
  );
}

/** A row: the name and when it changed, then what it holds (who wrote it, where nobody said); the tip holds the
 *  whole path and summary. */
function LibraryRow({
  groupId,
  doc,
  api,
  open,
  onOpen,
  onMenu,
}: {
  groupId: number;
  doc: LibraryDoc;
  api: Api;
  open: string | null;
  onOpen: (name: string) => void;
  onMenu: (menu: DocMenuState) => void;
}) {
  return (
    <button
      type="button"
      className="document"
      aria-current={open === doc.name || undefined}
      {...tip([doc.name, doc.summary].filter(Boolean).join("\n"))}
      onClick={() => onOpen(doc.name)}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu({ doc, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
      }}
      onKeyDown={(e) => {
        if (!isContextMenuKey(e)) return;
        e.preventDefault();
        onMenu({ doc, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
      }}
    >
      {isImage(doc.name) ? (
        <span className="doc-preview">
          <img src={api.libraryRawUrl(groupId, doc.name)} alt="" loading="lazy" />
        </span>
      ) : (
        <KindIcon name={doc.name} />
      )}
      <span className="doc-heading line">
        <b className="doc-title clip">{fileName(doc.name)}</b>
        <small className="doc-when">{timeAgo(doc.updated_at)}</small>
      </span>
      <span className="doc-summary clip">{doc.summary || doc.by || changedText(doc)}</span>
    </button>
  );
}

function buildDocMenu({
  doc,
  groupId,
  api,
  t,
  onOpen,
  onEdit,
  onMove,
  onRemove,
}: {
  doc: LibraryDoc;
  groupId: number;
  api: Api;
  t: TFunction<["library", "common"]>;
  onOpen: (name: string) => void;
  onEdit: (name: string) => void;
  onMove: (name: string) => void;
  onRemove: (name: string) => void;
}): Action[] {
  return [
    { id: "open", label: t("open"), icon: "book", onSelect: () => onOpen(doc.name) },
    ...(isMarkdown(doc.name) ? [{ id: "edit", label: t("edit"), icon: "edit", onSelect: () => onEdit(doc.name) }] : []),
    {
      id: "external",
      label: t("openExternal"),
      icon: "external",
      onSelect: () => void openDownload(api.libraryRawUrl(groupId, doc.name), fileName(doc.name)),
    },
    {
      id: "copy-link",
      label: t("copyLink"),
      icon: "link",
      onSelect: () => void navigator.clipboard.writeText(`lib:${doc.name}`).catch((e) => actions.fail(errorText(e))),
    },
    {
      id: "move",
      label: t("moveOrRename"),
      icon: "folder",
      separatorBefore: true,
      onSelect: () => onMove(doc.name),
    },
    {
      id: "delete",
      label: t("common:action.delete"),
      icon: "trash",
      destructive: true,
      onSelect: () => onRemove(doc.name),
    },
  ];
}
