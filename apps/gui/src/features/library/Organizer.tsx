// 整理 (design/js/organize.js): pick documents, then move them into a folder (button or drag onto the
// target row) or remove them, all at once. The target row only chooses where things go: the last
// folder moved into, else the library's top level; a new folder is named inline and made by the first
// move into it. Each batch folds its rows into an undo bar; 撤销 posts the batch's undo back.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { iconMotion } from "../../design/helpers";
import { animate, reduced, roll } from "../../design/motion";
import { errorText, type LibraryDoc, type LibraryOp, type LibraryUndo } from "../../lib/api";
import { fileName, fileSize } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";

const folderOf = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");
const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
const into = (folder: string, name: string) => (folder ? `${folder}/${fileName(name)}` : fileName(name));

/** The folder last moved into, per group (it stays the target next time). */
const TARGET = (groupId: number) => `quattro.library.target.${groupId}`;

/** A done batch: its rows (folded), its undo, and how it was laid out (for the paper stack). */
type Batch = { id: number; names: string[]; moved: boolean; undo: LibraryUndo; distances: number[] };

export function Organizer({ groupId, docs, onBack }: { groupId: number; docs: LibraryDoc[]; onBack: () => void }) {
  const { t } = useTranslation("library");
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
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [batches, setBatches] = useState<Batch[]>([]);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const selCount = useRef<HTMLElement>(null);
  const folderCount = useRef<HTMLSpanElement>(null);
  // like a detail, organizing widens the side panel while it is open
  useEffect(() => {
    actions.setPanelWide(true);
    return () => actions.setPanelWide(false);
  }, []);

  const packed = new Set(batches.flatMap((b) => b.names));
  const chosen = entries.filter((d) => picked.has(d.name) && !packed.has(d.name)).map((d) => d.name);
  const toMove = chosen.filter((n) => where.get(n) !== target);
  const inTarget = entries.filter((d) => where.get(d.name) === target).length;

  useLayoutEffect(() => {
    if (selCount.current) roll(selCount.current, chosen.length);
  }, [chosen.length]);
  useLayoutEffect(() => {
    if (folderCount.current) roll(folderCount.current, inTarget);
  }, [inTarget]);

  const slot = (name: string) => host.current?.querySelector<HTMLElement>(`[data-doc="${CSS.escape(name)}"]`);

  /** The rows of a batch rise into a short stack of paper on the first row (and back down on undo). */
  function layers(anchor: HTMLElement | null | undefined, distances: number[], back: boolean) {
    if (!anchor || reduced()) return;
    distances.slice(1).forEach((dy, j) => {
      const paper = document.createElement("span");
      paper.className = "paper-layer";
      paper.style.zIndex = String(-j);
      anchor.append(paper);
      const frames = [
        { opacity: 0.55, transform: `translateY(${dy}px)` },
        { opacity: 0.85, transform: `translateY(${(j + 1) * 10}px) scaleX(${1 - 0.045 * (j + 1)})` },
        { opacity: 0, transform: "translateY(0) scaleX(.87)" },
      ];
      const run = animate(paper, back ? frames.reverse() : frames, "shift", "flow");
      if (run) run.onfinish = run.oncancel = () => paper.remove();
      else paper.remove();
    });
  }
  /** Each moved row sends a sheet of paper into the target row. */
  function flights(names: string[]) {
    const row = host.current?.querySelector(".collection")?.getBoundingClientRect();
    if (!row || reduced()) return;
    const top = slot(names[0])?.getBoundingClientRect().y ?? 0;
    names.forEach((n, j) => {
      const here = slot(n)?.getBoundingClientRect();
      if (!here) return;
      const card = document.createElement("span");
      card.className = "paper-flight";
      card.innerHTML = (window as unknown as { QIcons: { icon: (n: string, o: object) => string } }).QIcons.icon(
        "file",
        {
          size: 17,
        },
      );
      card.style.cssText = `left:${here.x + 30}px;top:${here.y + 6}px`;
      document.body.append(card);
      const run = animate(
        card,
        [
          { transform: "none" },
          { transform: `translate(23px,${top - here.y - 6}px) rotate(${(j - 1) * 8}deg)`, offset: 0.42 },
          { transform: `translate(-18px,${row.y - here.y + 5}px) scale(.3)` },
        ],
        "shift",
        "flow",
        j * 18,
      );
      if (run) run.onfinish = run.oncancel = () => card.remove();
      else card.remove();
    });
  }

  async function pack(move: boolean) {
    const names = move ? toMove : chosen;
    if (!names.length || busy) return;
    const ops: LibraryOp[] = move
      ? names.map((n) => ({ op: "move", from: n, to: into(target, n) }))
      : names.map((n) => ({ op: "remove", name: n }));
    setBusy(true);
    try {
      const { undo } = await api.libraryBatch(groupId, { ops });
      const tops = names.map((n) => slot(n)?.getBoundingClientRect().top ?? 0);
      const distances = tops.map((y) => y - tops[0]);
      if (move) {
        flights(names);
        localStorage.setItem(TARGET(groupId), target);
        setWhere((w) => new Map([...w, ...names.map((n) => [n, target] as const)]));
        animate(
          host.current?.querySelector(".collection"),
          [{ scale: "1" }, { scale: "1.025" }, { scale: "1" }],
          "step",
          "ease",
          300,
        );
      } else
        // a removed document no longer counts in any folder
        setWhere((w) => {
          const next = new Map(w);
          names.forEach((n) => next.delete(n));
          return next;
        });
      layers(slot(names[0]), distances, false);
      setBatches((b) => [...b, { id: Date.now(), names, moved: move, undo, distances }]);
      setPicked((p) => new Set([...p].filter((n) => !names.includes(n))));
    } catch (e) {
      // the selection stays, so the boss can change the target or the names and try again
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function unpack(batch: Batch) {
    try {
      await api.libraryBatch(groupId, batch.undo);
    } catch (e) {
      actions.fail(errorText(e));
      return;
    }
    layers(slot(batch.names[0]), batch.distances, true);
    // moved or removed, each document is back in its own folder
    setWhere((w) => new Map([...w, ...batch.names.map((n) => [n, folderOf(n)] as const)]));
    setBatches((b) => b.filter((x) => x.id !== batch.id));
    requestAnimationFrame(() => slot(batch.names[0])?.querySelector<HTMLElement>(".candidate")?.focus());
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

  const choose = (folder: string) => {
    setTarget(folder);
    setMenu(false);
    setNaming(null);
  };
  const label = (folder: string) => folder || t("topLevel");

  return (
    <div className={`organizer ${dragging ? "dragging" : ""}`} ref={host}>
      <div className="organizer-bar">
        <button type="button" className="btn mini ghost organizer-back" onClick={onBack}>
          <Icon name="reply" size={14} />
          {t("back")}
        </button>
        <span className="fill" />
        <small>{t("organize")}</small>
      </div>

      <div className="collection-wrap">
        <button
          type="button"
          className="collection"
          aria-haspopup="menu"
          aria-expanded={menu}
          {...tip(t("targetHint"))}
          onClick={() => setMenu((m) => !m)}
          onDragOver={(e) => dragging && toMove.length && e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void pack(true);
          }}
        >
          <Icon name="folder" size={21} />
          <span className="collection-name">{label(target)}</span>
          <span className="folder-count" ref={folderCount} />
          <Icon name="chevron-right" size={14} />
        </button>
        {menu && (
          <div className="collection-menu" role="menu">
            {["", ...folders].map((f) => (
              <button
                key={f || "/"}
                type="button"
                role="menuitemradio"
                aria-checked={f === target}
                className="collection-item"
                onClick={() => choose(f)}
              >
                <Icon name={f === target ? "check" : "folder"} size={15} />
                <span className="file-name">{label(f)}</span>
              </button>
            ))}
            {naming === null ? (
              <button type="button" role="menuitem" className="collection-item" onClick={() => setNaming("")}>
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
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => {
                  const name = naming.trim().replace(/^\/+|\/+$/g, "");
                  if (e.key === "Enter" && name) {
                    setMade((m) => (m.includes(name) ? m : [...m, name]));
                    choose(name);
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setNaming(null);
                  }
                }}
              />
            )}
          </div>
        )}
      </div>

      <div className={`batch-head ${chosen.length ? "active" : ""}`}>
        <span className="batch-count">
          <b ref={selCount} />
          {t("selected", { count: chosen.length })}
        </span>
        <span className="fill" />
        <button
          type="button"
          className="btn mini"
          disabled={!toMove.length || busy}
          {...tip(chosen.length && !toMove.length ? t("allThere") : undefined)}
          onClick={() => void pack(true)}
        >
          <Icon name="folder" size={14} />
          {t("moveIn")}
        </button>
        <button type="button" className="btn mini" disabled={!chosen.length || busy} onClick={() => void pack(false)}>
          <Icon name="trash" size={14} />
          {t("discard")}
        </button>
      </div>

      <div className="batch-list">
        {entries.map((d) => {
          const batch = batches.find((b) => b.names.includes(d.name));
          const on = picked.has(d.name) && !batch;
          return (
            <div key={d.name} data-doc={d.name} className={`slot ${batch ? "packed" : ""}`}>
              <button
                type="button"
                draggable={!batch}
                inert={!!batch}
                className="candidate"
                aria-pressed={on}
                {...tip(d.name)}
                onClick={() => pick(d.name)}
                onDragStart={(e) => {
                  if (!on) pick(d.name, true);
                  setDragging(true);
                  e.dataTransfer.setData("text/plain", d.name);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDragging(false)}
              >
                <span className="tick">
                  <Icon name="check" size={14} />
                </span>
                <Icon name={isImage(d.name) ? "image" : "file"} size={18} />
                <span className="file-name">{d.name}</span>
                <small>{fileSize(d.size)}</small>
              </button>
              {batch?.names[0] === d.name && (
                <div className="batch-undo" role="status">
                  <Icon name={batch.moved ? "folder" : "trash"} />
                  <span className="fill">
                    {batch.moved
                      ? t("movedN", { count: batch.names.length })
                      : t("removedN", { count: batch.names.length })}
                  </span>
                  <button type="button" className="btn mini ghost" autoFocus onClick={() => void unpack(batch)}>
                    <Icon name="retry" size={14} />
                    {t("undo")}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <small className="organizer-hint">{t("dragHint")}</small>
    </div>
  );
}
