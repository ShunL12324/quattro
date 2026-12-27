// 整理 (design/js/organize.js): pick documents, then move them into a folder (button or drag onto the
// target row) or remove them, all at once. The target row only chooses where things go: the last
// folder moved into, else the library's top level; a new folder is named inline and made by the first
// move into it. Each batch folds its rows into an undo bar; 撤销 posts the batch's undo back.
import { type DragEvent, type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { iconMotion } from "../../design/helpers";
import { roll } from "../../design/motion";
import { errorText, type LibraryDoc, type LibraryOp, type LibraryUndo } from "../../lib/api";
import { fileName, fileSize } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { KindIcon } from "../../ui/KindIcon";
import { leavesAsCopy } from "../../ui/leaveMenu";
import { tip } from "../../ui/tooltip";
import { Pane } from "../panel/Pane";

const folderOf = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");
const into = (folder: string, name: string) => (folder ? `${folder}/${fileName(name)}` : fileName(name));

/** The folder last moved into, per group (it stays the target next time). */
const TARGET = (groupId: number) => `quattro.library.target.${groupId}`;

/** A done batch: its rows (folded) and its undo. */
interface Batch {
  id: number;
  names: string[];
  moved: boolean;
  undo: LibraryUndo;
}

export function Organizer({ groupId, docs, onBack }: { groupId: number; docs: LibraryDoc[]; onBack: () => void }) {
  const { t } = useTranslation("library");
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selCount = useRef<HTMLElement>(null);
  const folderCount = useRef<HTMLSpanElement>(null);
  const state = useOrganizerState(groupId, docs, host);

  useLayoutEffect(() => {
    if (selCount.current) roll(selCount.current, state.chosen.length);
  }, [state.chosen.length]);
  useLayoutEffect(() => {
    if (folderCount.current) roll(folderCount.current, state.inTarget);
  }, [state.inTarget]);

  const choose = (folder: string) => {
    state.choose(folder);
    trigger.current?.focus();
  };

  return (
    <div className={`organizer ${state.dragging && state.toMove.length ? "dragging" : ""}`} ref={host}>
      <div className="organizer-bar">
        <button type="button" className="btn mini ghost organizer-back" onClick={onBack}>
          <Icon name="back" size={14} />
          {t("back")}
        </button>
        <TargetFolderPicker
          folders={state.folders}
          target={state.target}
          menu={state.menu}
          naming={state.naming}
          canDrop={state.dragging && state.toMove.length > 0}
          folderCountRef={folderCount}
          triggerRef={trigger}
          onToggleMenu={() => state.setMenu((m) => !m)}
          onCloseMenu={state.closeMenu}
          onChoose={choose}
          onChangeNaming={state.setNaming}
          onCreateFolder={(name) => {
            state.createFolder(name);
            trigger.current?.focus();
          }}
          onDrop={state.dropToTarget}
        />
      </div>

      {/* what to do here, until something is picked; then what can be done with it, in the same place */}
      <div className="batch-head" data-picked={state.chosen.length > 0 || undefined}>
        <small className="organizer-hint" aria-hidden={state.chosen.length > 0}>
          {t("dragHint")}
        </small>
        <div className="batch-picked" inert={!state.chosen.length}>
          <span className="batch-count">
            <b ref={selCount} />
            {t("selected", { count: state.chosen.length })}
          </span>
          <span className="fill" />
          <button type="button" className="btn mini ghost" disabled={state.busy} onClick={() => void state.pack(false)}>
            {t("discard")}
          </button>
          <button
            type="button"
            className="btn mini"
            disabled={!state.toMove.length || state.busy}
            {...tip(state.chosen.length && !state.toMove.length ? t("allThere") : undefined)}
            onClick={() => void state.pack(true)}
          >
            {t("moveIn")}
          </button>
        </div>
      </div>

      {/* only the documents scroll: the way back, where to and what is picked stay */}
      <Pane label={t("listLabel", { count: state.entries.length })}>
        <div className="batch-list">
          {state.entries.map((d) => {
            const batch = state.batches.find((b) => b.names.includes(d.name));
            const on = state.picked.has(d.name) && !batch;
            return (
              <OrganizerSlot
                key={d.name}
                doc={d}
                batch={batch}
                checked={on}
                busy={state.busy}
                onPick={() => state.pick(d.name)}
                onDragStart={(e) => state.startDrag(d.name, on, e)}
                onDragEnd={state.endDrag}
                onUnpack={(b) => void state.unpack(b)}
              />
            );
          })}
        </div>
      </Pane>
    </div>
  );
}

function useOrganizerState(groupId: number, docs: LibraryDoc[], hostRef: RefObject<HTMLDivElement | null>) {
  const api = useStore((s) => s.api)!;
  // the documents as they were when 整理 opened: rows stay put while batches fold and unfold
  const [entries] = useState(() => [...docs].sort((a, b) => a.name.localeCompare(b.name)));
  const [where, setWhere] = useState(() => new Map(entries.map((d) => [d.name, folderOf(d.name)])));
  const [made, setMade] = useState<string[]>([]);
  const folders = useMemo(
    () => [...new Set([...entries.map((d) => folderOf(d.name)), ...made].filter(Boolean))].sort(),
    [entries, made],
  );
  const [target, setTarget] = useState(() => {
    const last = localStorage.getItem(TARGET(groupId)) ?? "";
    return folders.includes(last) ? last : "";
  });
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [batches, setBatches] = useState<Batch[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [menu, setMenu] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  /** The document picked only by dragging it: let go elsewhere, it is as before. */
  const pickedByDrag = useRef<string | null>(null);

  const packed = new Set(batches.flatMap((b) => b.names));
  const chosen = entries.filter((d) => picked.has(d.name) && !packed.has(d.name)).map((d) => d.name);
  const toMove = chosen.filter((n) => where.get(n) !== target);
  const inTarget = entries.filter((d) => where.get(d.name) === target).length;

  const slot = (name: string) => hostRef.current?.querySelector<HTMLElement>(`[data-doc="${CSS.escape(name)}"]`);
  const releaseBusy = () => {
    busyRef.current = false;
    setBusy(false);
  };

  async function pack(move: boolean) {
    const names = move ? toMove : chosen;
    if (!names.length || busyRef.current) return;
    const ops: LibraryOp[] = move
      ? names.map((n) => ({ op: "move", from: n, to: into(target, n) }))
      : names.map((n) => ({ op: "remove", name: n }));
    busyRef.current = true;
    setBusy(true);
    try {
      const { undo } = await api.libraryBatch(groupId, { ops });
      if (move) {
        localStorage.setItem(TARGET(groupId), target);
        setWhere((w) => new Map([...w, ...names.map((n) => [n, target] as const)]));
      } else {
        // a removed document no longer counts in any folder
        setWhere((w) => {
          const next = new Map(w);
          names.forEach((n) => next.delete(n));
          return next;
        });
      }
      setBatches((b) => [...b, { id: Date.now(), names, moved: move, undo }]);
      setPicked((p) => new Set([...p].filter((n) => !names.includes(n))));
    } catch (e) {
      // the selection stays, so the boss can change the target or the names and try again
      actions.fail(errorText(e));
    } finally {
      releaseBusy();
    }
  }

  async function unpack(batch: Batch) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await api.libraryBatch(groupId, batch.undo);
      // moved or removed, each document is back in its own folder
      setWhere((w) => new Map([...w, ...batch.names.map((n) => [n, folderOf(n)] as const)]));
      setBatches((b) => b.filter((x) => x.id !== batch.id));
      requestAnimationFrame(() => slot(batch.names[0])?.querySelector<HTMLElement>(".candidate")?.focus());
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      releaseBusy();
    }
  }

  const pick = (name: string, on?: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      if (on ?? !next.has(name)) {
        next.add(name);
        iconMotion(slot(name)?.querySelector(".tick svg"), true);
      } else next.delete(name);
      return next;
    });

  const closeMenu = () => {
    setMenu(false);
    setNaming(null);
  };
  const choose = (folder: string) => {
    setTarget(folder);
    closeMenu();
  };
  const createFolder = (name: string) => {
    setMade((m) => (m.includes(name) ? m : [...m, name]));
    choose(name);
  };
  const startDrag = (name: string, alreadyPicked: boolean, e: DragEvent<HTMLButtonElement>) => {
    pickedByDrag.current = alreadyPicked ? null : name;
    if (!alreadyPicked) pick(name, true);
    setDragging(true);
    e.dataTransfer.setData("text/plain", name);
    e.dataTransfer.effectAllowed = "move";
  };
  const endDrag = () => {
    setDragging(false);
    if (pickedByDrag.current) pick(pickedByDrag.current, false);
    pickedByDrag.current = null;
  };
  const dropToTarget = () => {
    pickedByDrag.current = null;
    void pack(true);
  };

  return {
    entries,
    folders,
    target,
    picked,
    batches,
    busy,
    menu,
    setMenu,
    naming,
    setNaming,
    dragging,
    chosen,
    toMove,
    inTarget,
    pack,
    unpack,
    pick,
    closeMenu,
    choose,
    createFolder,
    startDrag,
    endDrag,
    dropToTarget,
  };
}

function TargetFolderPicker({
  folders,
  target,
  menu,
  naming,
  canDrop,
  folderCountRef,
  triggerRef,
  onToggleMenu,
  onCloseMenu,
  onChoose,
  onChangeNaming,
  onCreateFolder,
  onDrop,
}: {
  folders: string[];
  target: string;
  menu: boolean;
  naming: string | null;
  canDrop: boolean;
  folderCountRef: RefObject<HTMLSpanElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onChoose: (folder: string) => void;
  onChangeNaming: (value: string | null) => void;
  onCreateFolder: (name: string) => void;
  onDrop: () => void;
}) {
  const { t } = useTranslation("library");
  const label = (folder: string) => folder || t("topLevel");
  return (
    /* eslint-disable-next-line jsx-a11y-x/no-static-element-interactions -- handles Escape from the open folder dropdown menu inside */
    <div
      className="collection-wrap"
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && onCloseMenu()}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !menu) return;
        e.preventDefault();
        e.stopPropagation();
        onCloseMenu();
        triggerRef.current?.focus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="collection"
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={onToggleMenu}
        onDragOver={(e) => {
          if (!canDrop) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }}
        onDrop={(e) => {
          e.preventDefault();
          onDrop();
        }}
      >
        <span className="collection-word">{t("moveTo")}</span>
        <span className="collection-name">{label(target)}</span>
        <span className="folder-count" ref={folderCountRef} />
        <Icon name="chevron-down" size={14} />
      </button>
      {menu && (
        <div ref={leavesAsCopy} className="collection-menu" role="menu" tabIndex={-1}>
          {["", ...folders].map((f) => (
            <button
              key={f || "/"}
              type="button"
              role="menuitemradio"
              aria-checked={f === target}
              className="collection-item"
              onClick={() => onChoose(f)}
            >
              <Icon name={f === target ? "check" : "folder"} size={15} />
              <span className="file-name">{label(f)}</span>
            </button>
          ))}
          {naming === null ? (
            <button type="button" role="menuitem" className="collection-item" onClick={() => onChangeNaming("")}>
              <Icon name="plus" size={15} />
              {t("newFolder")}
            </button>
          ) : (
            <input
              className="input collection-input"
              autoFocus
              value={naming}
              placeholder={t("newFolderHint")}
              aria-label={t("newFolder")}
              onChange={(e) => onChangeNaming(e.target.value)}
              onKeyDown={(e) => {
                const name = naming.trim().replace(/^\/+|\/+$/g, "");
                if (e.key === "Enter" && name) onCreateFolder(name);
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onChangeNaming(null);
                }
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function OrganizerSlot({
  doc,
  batch,
  checked,
  busy,
  onPick,
  onDragStart,
  onDragEnd,
  onUnpack,
}: {
  doc: LibraryDoc;
  batch?: Batch;
  checked: boolean;
  busy: boolean;
  onPick: () => void;
  onDragStart: (e: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onUnpack: (batch: Batch) => void;
}) {
  const { t } = useTranslation("library");
  return (
    <div data-doc={doc.name} className={`slot ${batch ? "packed" : ""}`}>
      <button
        type="button"
        draggable={!batch}
        inert={!!batch}
        className="candidate"
        role="checkbox"
        aria-checked={checked}
        {...tip(doc.name)}
        onClick={onPick}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        <span className="tick">
          <Icon name="check" size={14} />
        </span>
        <KindIcon name={doc.name} />
        <span className="file-name">
          {fileName(doc.name)}
          {folderOf(doc.name) && <small className="candidate-dir">{folderOf(doc.name)}</small>}
        </span>
        <small>{fileSize(doc.size)}</small>
      </button>
      {batch?.names[0] === doc.name && (
        <div className="batch-undo" role="status">
          <Icon name={batch.moved ? "folder" : "trash"} />
          <span className="fill">
            {batch.moved ? t("movedN", { count: batch.names.length }) : t("removedN", { count: batch.names.length })}
          </span>
          <button type="button" className="btn mini ghost" autoFocus disabled={busy} onClick={() => onUnpack(batch)}>
            {t("undo")}
          </button>
        </div>
      )}
    </div>
  );
}
