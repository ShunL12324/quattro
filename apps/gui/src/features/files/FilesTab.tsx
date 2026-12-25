// The 文件 tab (design/js/inspect.js browser): the group's folder as a tree. A folder opens in place
// under its row (a guide line runs down its contents); the path of the row last chosen sits above,
// each part leading back to that folder (the middle ones fold into a menu when deep). The folders
// shown are read again after each turn, so what the team adds shows up. A file opens as a preview:
// its path, the text with line numbers, and what it is (kind, size, read-only).
import { type CSSProperties, Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { Icon } from "../../design";
import { arrive } from "../../design/motion";
import { errorText, type FilePreview, inTauri, isRemote, type TreeEntry } from "../../lib/api";
import { isImageFile, isVideoFile } from "../../lib/fileKind";
import { fileSize } from "../../lib/format";
import { openDownload, openLocal, reveal } from "../../lib/reveal";
import { actions, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { KindIcon } from "../../ui/KindIcon";
import { tip } from "../../ui/tooltip";
import { VideoPlayer } from "../media/VideoPlayer";
import { Detail } from "../panel/Detail";
import { type Step } from "../panel/DetailPage";

/** A file size with the locale's digits (the units are the same everywhere). */
const size = (n: number | null) => (n === null ? "" : fileSize(n));
const ext = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "";
/** Source files, by extension, with the name of their language (a kind the preview names). */
const LANGUAGES: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  json: "JSON",
  rs: "Rust",
  py: "Python",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  swift: "Swift",
  c: "C",
  h: "C",
  cpp: "C++",
  cs: "C#",
  css: "CSS",
  html: "HTML",
  vue: "Vue",
  sh: "Shell",
  ps1: "PowerShell",
  toml: "TOML",
  yaml: "YAML",
  yml: "YAML",
  sql: "SQL",
  md: "Markdown",
};
/** The last part of a folder path (the group's folder shows under its own name). */
const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export function FilesTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("files");
  const api = useStore((s) => s.api)!;
  const runSeq = useStore((s) => s.runSeq);
  const cwd = useStore((s) => s.groups.find((g) => g.id === groupId)?.cwd ?? "");
  // the entries read so far per folder ("" = the group's folder), the folders open, the row chosen
  const [entries, setEntries] = useState<Record<string, TreeEntry[]>>({});
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [current, setCurrent] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [file, setFile] = useState<TreeEntry | null>(null);

  const read = useCallback(
    (d: string) =>
      api.tree(groupId, d).then(
        // an unchanged folder keeps its list, so its rows are not drawn again
        (list) => (
          setEntries((e) => (JSON.stringify(e[d]) === JSON.stringify(list) ? e : { ...e, [d]: list })),
          d === "" && setErr(null)
        ),
        (e) => d === "" && setErr(e),
      ),
    [api, groupId],
  );
  // the group's folder and every folder open, read again after every turn (the team may have added
  // or removed files)
  const shown = useRef(open);
  useEffect(() => {
    shown.current = open;
  }, [open]);
  useEffect(() => {
    for (const d of ["", ...shown.current]) void read(d);
  }, [read, runSeq]);

  const toggle = (dir: string) => {
    setCurrent(dir);
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        void read(dir);
      }
      return next;
    });
  };
  // a part of the path: that folder chosen, open, with every folder above it
  const reach = (dir: string) => {
    setCurrent(dir);
    setOpen((o) => {
      const next = new Set(o);
      for (let d = dir; d; d = parentOf(d)) {
        if (!next.has(d)) void read(d);
        next.add(d);
      }
      return next;
    });
  };

  // the files of the open one's folder, in the tree's order, for ← → in its preview
  const siblings = file ? (entries[parentOf(file.path)] ?? []).filter((e) => !e.dir) : [];
  const at = file ? siblings.findIndex((e) => e.path === file.path) : -1;
  const go = (e: TreeEntry) => (setCurrent(e.path), setFile(e));
  const step =
    at < 0
      ? undefined
      : {
          at: at + 1,
          of: siblings.length,
          prev: at > 0 ? () => go(siblings[at - 1]) : undefined,
          next: at < siblings.length - 1 ? () => go(siblings[at + 1]) : undefined,
        };

  return (
    <>
      <Tree
        groupId={groupId}
        root={baseName(cwd) || t("title")}
        cwd={cwd}
        entries={entries}
        open={open}
        current={current}
        activeFile={file?.path ?? null}
        err={err}
        onToggle={toggle}
        onReach={reach}
        onFile={(e) => (setCurrent(e.path), setFile(e))}
      />
      {file && <Preview groupId={groupId} entry={file} cwd={cwd} step={step} onBack={() => setFile(null)} />}
    </>
  );
}

function Tree({
  groupId,
  root,
  cwd,
  entries,
  open,
  current,
  activeFile,
  err,
  onToggle,
  onReach,
  onFile,
}: {
  groupId: number;
  root: string;
  cwd: string;
  entries: Record<string, TreeEntry[]>;
  open: ReadonlySet<string>;
  current: string;
  activeFile: string | null;
  err: unknown;
  onToggle: (dir: string) => void;
  onReach: (dir: string) => void;
  onFile: (e: TreeEntry) => void;
}) {
  const { t } = useTranslation(["files", "common"]);
  const api = useStore((s) => s.api)!;
  const host = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{
    entry: TreeEntry;
    pos: { x: number; y: number };
    returnEl: HTMLButtonElement | null;
  } | null>(null);
  // a folder just opened: its contents arrive under it (once read), the row chosen comes into view.
  // Only reveal when `current` actually changes (or a crumb was clicked), not when Activity
  // reconnects effects on a tab switch or background refresh updates `entries` (#561).
  const opened = useRef<string | null>(null);
  const revealed = useRef("");
  const wantReveal = useRef(false);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const row = current ? el.querySelector<HTMLElement>(`[data-path="${CSS.escape(current)}"]`) : null;
    if (row && (wantReveal.current || current !== revealed.current)) {
      wantReveal.current = false;
      revealed.current = current;
      row.scrollIntoView({ block: "nearest" });
    } else if (!current) {
      wantReveal.current = false;
      revealed.current = "";
    }
    const dir = opened.current;
    if (dir === null || !entries[dir]) return;
    opened.current = null;
    arrive(row?.nextElementSibling?.matches(".tree-group") ? row.nextElementSibling : null, 0, -4);
  }, [current, open, entries]);

  // the path of the row chosen: its folder for a file, itself for a folder
  const at = current && !open.has(current) && !entries[current] ? parentOf(current) : current;
  const keys = at ? at.split("/") : [];
  const path = (j: number) => keys.slice(0, j + 1).join("/");
  const crumb = (label: string, to: string, title?: string) => (
    <button
      key={to}
      type="button"
      className="crumb"
      {...tip(title ?? label)}
      onClick={() => {
        wantReveal.current = true;
        onReach(to);
      }}
    >
      {label}
    </button>
  );

  const rows = (dir: string, depth: number) => {
    const list = entries[dir];
    if (list === undefined)
      return (
        <small className="file-empty tree-note" style={{ "--depth": depth } as CSSProperties}>
          {t("loading")}
        </small>
      );
    if (!list.length)
      return (
        <small className="file-empty tree-note" style={{ "--depth": depth } as CSSProperties}>
          {dir ? t("emptyFolder") : t("emptyRoot")}
        </small>
      );
    return list.map((e) => {
      const isOpen = e.dir && open.has(e.path);
      return (
        <Fragment key={e.path}>
          <button
            type="button"
            role="treeitem"
            className="file tree-row"
            style={{ "--depth": depth } as CSSProperties}
            data-path={e.path}
            aria-expanded={e.dir ? isOpen : undefined}
            aria-current={e.path === activeFile || undefined}
            {...tip(e.path)}
            onClick={() => {
              if (!e.dir) return onFile(e);
              if (!isOpen) opened.current = e.path;
              onToggle(e.path);
            }}
            onContextMenu={(ev) => {
              ev.preventDefault();
              setMenu({ entry: e, pos: { x: ev.clientX, y: ev.clientY }, returnEl: ev.currentTarget });
            }}
            onKeyDown={(ev) => {
              if (!isContextMenuKey(ev)) return;
              ev.preventDefault();
              setMenu({ entry: e, pos: anchorFromElement(ev.currentTarget), returnEl: ev.currentTarget });
            }}
          >
            {e.dir ? <Icon name="chevron-right" size={12} /> : <span className="tree-gap" />}
            <KindIcon name={e.name} dir={e.dir} open={!!isOpen} />
            <span className="file-name">{e.name}</span>
            {!e.dir && <small>{size(e.size)}</small>}
          </button>
          {isOpen && (
            <div className="tree-group" role="group" style={{ "--depth": depth } as CSSProperties}>
              {rows(e.path, depth + 1)}
            </div>
          )}
        </Fragment>
      );
    });
  };

  const menuItems: Action[] = [];
  if (menu) {
    const entry = menu.entry;
    const isOpen = entry.dir && open.has(entry.path);
    const full = `${cwd.replace(/[\\/]+$/, "")}/${entry.path}`;
    const remote = isRemote(groupId);
    if (entry.dir) {
      menuItems.push({
        id: "toggle",
        label: isOpen ? t("common:action.collapse") : t("common:action.expand"),
        icon: isOpen ? "chevron-down" : "chevron-right",
        onSelect: () => onToggle(entry.path),
      });
    } else {
      menuItems.push({ id: "preview", label: t("openPreview"), icon: "eye", onSelect: () => onFile(entry) });
      // a file of this computer: with the app the system opens it with
      if (!remote && inTauri)
        menuItems.push({
          id: "open",
          label: t("common:action.openDefault"),
          icon: "external",
          onSelect: () => void openLocal(full),
        });
    }
    menuItems.push({
      id: "copy-path",
      label: t("copyPath"),
      icon: "copy",
      separatorBefore: true,
      onSelect: () => void navigator.clipboard.writeText(full).catch((e) => actions.fail(errorText(e))),
    });
    if (remote && !entry.dir) {
      menuItems.push({
        id: "download",
        label: t("download"),
        icon: "download",
        onSelect: () => void openDownload(api.fileUrl(groupId, entry.path), entry.name),
      });
    } else if (!remote && inTauri) {
      menuItems.push({
        id: "reveal",
        label: isMac ? t("common:action.revealMac") : t("common:action.reveal"),
        icon: "folder",
        onSelect: () => void reveal(full),
      });
    }
  }

  return (
    <div className="browser" ref={host}>
      {/* where the row chosen is; the full path in each part's tip */}
      <div className="folder-head">
        <nav className="path-line" aria-label={t("pathLabel")}>
          {crumb(root, "", cwd)}
          {keys.length > 1 && (
            <details className="ancestors">
              <summary aria-label={t("ancestors")} {...tip(t("ancestors"))}>
                <Icon name="more" size={16} />
              </summary>
              <div className="ancestors-menu">{keys.slice(0, -1).map((k, j) => crumb(k, path(j)))}</div>
            </details>
          )}
          {keys.length > 0 && (
            <>
              <Icon name="chevron-right" size={13} />
              {crumb(keys[keys.length - 1], at)}
            </>
          )}
        </nav>
      </div>
      {err ? (
        <div className="err-msg">{errorText(err) || t("readFailed")}</div>
      ) : (
        <div className="file-items file-tree" role="tree" aria-label={t("treeLabel")}>
          {rows("", 0)}
        </div>
      )}
      {menu && (
        <ContextMenu
          label={t("fileActions")}
          items={menuItems}
          pos={menu.pos}
          onClose={(refocus) => {
            const targetEl = menu.returnEl;
            setMenu(null);
            if (refocus) targetEl?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

function Preview({
  groupId,
  entry,
  cwd,
  step,
  onBack,
}: {
  groupId: number;
  entry: TreeEntry;
  cwd: string;
  /** Its place among its folder's files, for ← → (the dialog stays open while it steps). */
  step?: Step;
  onBack: () => void;
}) {
  const { t } = useTranslation(["files", "common", "app"]);
  const api = useStore((s) => s.api)!;
  const [data, setData] = useState<FilePreview | { error: unknown } | null>(null);
  const [copied, setCopied] = useState(false);
  const [videoError, setVideoError] = useState(false);
  // stepped to another file: start it afresh
  const [shown, setShown] = useState(entry.path);
  if (shown !== entry.path) {
    setShown(entry.path);
    setData(null);
    setCopied(false);
    setVideoError(false);
  }
  const picture = isImageFile(entry.name);
  const video = isVideoFile(entry.name);
  useEffect(() => {
    if (picture || video) return;
    let live = true;
    api.file(groupId, entry.path).then(
      (p) => live && setData(p),
      (e) => live && setData({ error: e }),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, entry.path, picture, video]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  const dir = parentOf(entry.path);
  const full = `${cwd.replace(/[\\/]+$/, "")}/${entry.path}`;
  const remote = isRemote(groupId);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(full);
      setCopied(true);
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  const text = data && !("error" in data) ? data.text : null;
  const rawUrl = api.fileUrl(groupId, entry.path);
  const openExternal = remote
    ? () => void openDownload(rawUrl, entry.name)
    : inTauri
      ? () => void openLocal(full)
      : undefined;
  const openLabel = video ? t("app:viewer.openPlayer") : t("common:action.openDefault");
  // what it is: the language (by extension), its size, and that it is read here only
  const kind = [
    picture || video ? ext(entry.name).toUpperCase() : LANGUAGES[ext(entry.name)],
    size(data && !("error" in data) ? data.size : entry.size),
    t("readOnly"),
  ]
    .filter(Boolean)
    .join(" · ");
  const revealBtn = remote
    ? !(video && videoError) && (
        <button type="button" className="btn mini ghost" onClick={() => void openDownload(rawUrl, entry.name)}>
          <Icon name="download" size={14} />
          {t("download")}
        </button>
      )
    : inTauri && (
        <>
          {!(video && videoError) && (
            <button type="button" className="btn mini ghost" onClick={() => void openLocal(full)}>
              <Icon name="external" size={14} />
              {openLabel}
            </button>
          )}
          <button type="button" className="btn mini ghost" onClick={() => reveal(full)}>
            <Icon name="folder" size={14} />
            {isMac ? t("common:action.revealMac") : t("common:action.reveal")}
          </button>
        </>
      );
  return (
    <Detail
      className="files-reader"
      step={step}
      shows={entry.path}
      back={t("back")}
      onBack={onBack}
      title={entry.name}
      sub={[baseName(cwd), ...(dir ? dir.split("/") : [])].join(" / ")}
      tools={
        <button
          type="button"
          className="tool mini"
          aria-label={t("copyPath")}
          {...tip(copied ? t("copied") : `${t("copyPath")} · ${full}`)}
          onClick={() => void copy()}
        >
          <Icon name={copied ? "check" : "copy"} size={15} />
        </button>
      }
    >
      {picture ? (
        <button
          type="button"
          className="file-image-wrap"
          onClick={() =>
            actions.viewImages([
              {
                src: rawUrl,
                name: entry.name,
                open: openExternal,
              },
            ])
          }
        >
          <img src={rawUrl} alt={entry.name} />
        </button>
      ) : video ? (
        <VideoPlayer
          key={rawUrl}
          inline
          src={rawUrl}
          name={entry.name}
          openLabel={openLabel}
          onOpenExternal={openExternal}
          onErrorChange={setVideoError}
        />
      ) : data === null ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : "error" in data ? (
        <div className="err-msg">{errorText(data.error)}</div>
      ) : text === null ? (
        <div className="panel-quiet">{t("noPreview")}</div>
      ) : (
        <Source text={text} />
      )}
      {(picture || video || (data !== null && !("error" in data))) && (
        <div className="file-meta-bar">
          <small className="file-kind">{kind}</small>
          {revealBtn}
        </div>
      )}
    </Detail>
  );
}

/** A file's text with its line numbers in a column that stays put while the text scrolls sideways. */
function Source({ text }: { text: string }) {
  const lines = text.replace(/\n$/, "").split("\n");
  return (
    <div className="file-source">
      <pre className="file-lines" aria-hidden>
        {lines.map((_, i) => i + 1).join("\n")}
      </pre>
      <pre className="file-text">{lines.join("\n")}</pre>
    </div>
  );
}
