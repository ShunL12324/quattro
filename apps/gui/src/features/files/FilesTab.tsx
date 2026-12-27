// The 文件 tab (design/js/inspect.js browser): the group's folder as a tree. A folder opens in place
// under its row (a guide line runs down its contents); the path of the row last chosen sits above,
// each part leading back to that folder (the middle ones fold into a menu when deep). The folders
// shown are read again after each turn, so what the team adds shows up. A file opens as a page: its name, one
// line on where and what it is, then the file with the page's whole height; a Markdown file as a document.
import { type CSSProperties, Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, type FilePreview, inTauri, isRemote, type TreeEntry } from "../../lib/api";
import { isImageFile, isVideoFile } from "../../lib/fileKind";
import { fileSize } from "../../lib/format";
import { isMac } from "../../lib/platform";
import { openDownload, openLocal, reveal } from "../../lib/reveal";
import { actions, useStore } from "../../lib/store";
import { type Action, Actions, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { KindIcon } from "../../ui/KindIcon";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { MarkdownBody } from "../chat/Markdown";
import { withoutFrontmatter } from "../library/text";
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
/** Names in a file of the project are not members to call. */
const NOBODY = new Set<string>();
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
  const [errors, setErrors] = useState<Record<string, unknown>>({});
  const [file, setFile] = useState<TreeEntry | null>(null);

  const clearError = useCallback((d: string) => {
    setErrors((prev) => {
      if (!(d in prev)) return prev;
      const next = { ...prev };
      delete next[d];
      return next;
    });
  }, []);

  const read = useCallback(
    (d: string) =>
      api.tree(groupId, d).then(
        // an unchanged folder keeps its list, so its rows are not drawn again
        (list) => (
          setEntries((e) => (JSON.stringify(e[d]) === JSON.stringify(list) ? e : { ...e, [d]: list })),
          clearError(d)
        ),
        (e: unknown) => setErrors((prev) => ({ ...prev, [d]: e })),
      ),
    [api, groupId, clearError],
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
    const opening = !open.has(dir);
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
    if (opening) {
      clearError(dir);
      void read(dir);
    }
  };
  // a part of the path: that folder chosen, open, with every folder above it
  const reach = (dir: string) => {
    setCurrent(dir);
    const toRead: string[] = [];
    for (let d = dir; d; d = parentOf(d)) {
      if (!open.has(d)) toRead.push(d);
    }
    setOpen((o) => {
      const next = new Set(o);
      for (let d = dir; d; d = parentOf(d)) next.add(d);
      return next;
    });
    for (const d of toRead) {
      clearError(d);
      void read(d);
    }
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
        errors={errors}
        onRetry={(dir) => (clearError(dir), void read(dir))}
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
  errors,
  onRetry,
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
  errors: Record<string, unknown>;
  onRetry: (dir: string) => void;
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
  // the row chosen comes into view.
  // Only reveal when `current` actually changes (or a crumb was clicked), not when Activity
  // reconnects effects on a tab switch or background refresh updates `entries` (#561).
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
    if (dir in errors)
      return (
        <div className="tree-note" style={{ "--depth": depth } as CSSProperties}>
          <PaneState text={t("readFailed")} error={errors[dir]} onRetry={() => onRetry(dir)} />
        </div>
      );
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
          {t("emptyFolder")}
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
            aria-selected={e.path === activeFile}
            aria-current={e.path === activeFile || undefined}
            {...tip(e.path)}
            onClick={() => {
              if (!e.dir) return onFile(e);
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
            <KindIcon name={e.name} dir={e.dir} open={isOpen} />
            <span className="file-name">{e.name}</span>
            {!e.dir && <small>{size(e.size)}</small>}
          </button>
          {e.dir && (
            <Unfold open={isOpen}>
              <div className="tree-group" role="group" style={{ "--depth": depth } as CSSProperties}>
                {rows(e.path, depth + 1)}
              </div>
            </Unfold>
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
            <Actions
              compact
              label={t("ancestors")}
              items={keys.slice(0, -1).map((k, j) => ({
                id: path(j),
                label: k,
                icon: "folder",
                onSelect: () => {
                  wantReveal.current = true;
                  onReach(path(j));
                },
              }))}
            />
          )}
          {keys.length > 0 && (
            <>
              <Icon name="chevron-right" size={13} />
              {crumb(keys[keys.length - 1], at)}
            </>
          )}
        </nav>
      </div>
      {"" in errors ? (
        <PaneState text={t("readFailed")} error={errors[""]} onRetry={() => onRetry("")} />
      ) : !entries[""] ? (
        <PaneState loading text={t("loading")} />
      ) : !entries[""].length ? (
        <PaneState text={t("emptyRoot")} />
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
  const [tries, setTries] = useState(0);
  const [videoError, setVideoError] = useState(false);
  // stepped to another file: start it afresh
  const [shown, setShown] = useState(entry.path);
  if (shown !== entry.path) {
    setShown(entry.path);
    setData(null);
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
  }, [api, groupId, entry.path, picture, video, tries]);
  const dir = parentOf(entry.path);
  const full = `${cwd.replace(/[\\/]+$/, "")}/${entry.path}`;
  const remote = isRemote(groupId);
  const text = data && !("error" in data) ? data.text : null;
  const rawUrl = api.fileUrl(groupId, entry.path);
  const openExternal = remote
    ? () => void openDownload(rawUrl, entry.name)
    : inTauri
      ? () => void openLocal(full)
      : undefined;
  const openLabel = remote ? t("download") : video ? t("app:viewer.openPlayer") : t("common:action.openDefault");
  // where it is and what it is: its folder, the language (by extension), its size, and that it is read here only
  const sub = [
    [baseName(cwd), ...(dir ? dir.split("/") : [])].join(" / "),
    picture || video ? ext(entry.name).toUpperCase() : LANGUAGES[ext(entry.name)],
    size(data && !("error" in data) ? data.size : entry.size),
    t("readOnly"),
  ]
    .filter(Boolean)
    .join(" · ");
  const openBtn = (className: string) =>
    openExternal && (
      <button type="button" className={className} onClick={openExternal}>
        <Icon name={remote ? "download" : "external"} size={14} />
        {openLabel}
      </button>
    );
  // what cannot be shown here has the button in its place, a video that fails brings its own
  const unseen = data !== null && !("error" in data) && text === null;
  return (
    <Detail
      className="files-reader"
      step={step}
      shows={entry.path}
      back={t("back")}
      onBack={onBack}
      title={entry.name}
      sub={sub}
      tools={
        <>
          {!unseen && !videoError && openBtn("btn mini ghost")}
          <Actions
            compact
            label={t("fileActions")}
            items={[
              {
                id: "copy-path",
                label: t("copyPath"),
                icon: "copy",
                onSelect: () => void navigator.clipboard.writeText(full).catch((e) => actions.fail(errorText(e))),
              },
              ...(!remote && inTauri
                ? [
                    {
                      id: "reveal",
                      label: isMac ? t("common:action.revealMac") : t("common:action.reveal"),
                      icon: "folder",
                      onSelect: () => void reveal(full),
                    },
                  ]
                : []),
            ]}
          />
        </>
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
        <PaneState loading text={t("loading")} />
      ) : "error" in data ? (
        <PaneState
          text={t("fileFailed")}
          error={data.error}
          onRetry={() => {
            setData(null);
            setTries((n) => n + 1);
          }}
        />
      ) : text === null ? (
        <PaneState text={t("noPreview")}>{openBtn("btn mini")}</PaneState>
      ) : ext(entry.name) === "md" ? (
        <div className="doc-text">
          <MarkdownBody text={withoutFrontmatter(text)} names={NOBODY} />
        </div>
      ) : (
        <Source text={text} />
      )}
    </Detail>
  );
}

/** A file's text; a long line wraps, and its number (drawn by the style sheet, so never copied) stays at its start. */
function Source({ text }: { text: string }) {
  const lines = text.replace(/\n$/, "").split("\n");
  return (
    <div className="file-source">
      <pre className="file-text" style={{ "--digits": String(lines.length).length } as CSSProperties}>
        {lines.map((line, i) => (
          // eslint-disable-next-line @eslint-react/no-array-index-key -- fixed read-only source lines; line number is the line's identity
          <span key={i} className="file-line">
            {`${line}\n`}
          </span>
        ))}
      </pre>
    </div>
  );
}
