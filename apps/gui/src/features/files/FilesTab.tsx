// The 文件 tab (design/js/inspect.js browser): the group's folder, one folder at a time. A path line
// leads back up (the middle folders fold into a menu when deep), the folder's entries are listed
// below and are read again after each turn, so what the team adds shows up. A file opens as a preview.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { Icon } from "../../design";
import { animate, arrive, cascade } from "../../design/motion";
import { errorText, type FilePreview, inTauri, isRemote, type TreeEntry } from "../../lib/api";
import { fileSize } from "../../lib/format";
import { openDownload, reveal } from "../../lib/reveal";
import { useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { Detail } from "../panel/Detail";

/** A file size with the locale's digits (the units are the same everywhere). */
const size = (n: number | null) => (n === null ? "" : fileSize(n));
const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(name);
/** The last part of a folder path (the group's folder shows under its own name). */
const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;

export function FilesTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("files");
  const api = useStore((s) => s.api)!;
  const runSeq = useStore((s) => s.runSeq);
  const cwd = useStore((s) => s.groups.find((g) => g.id === groupId)?.cwd ?? "");
  // the folder shown ("" = the group's folder) and the entries read so far, per folder
  const [dir, setDir] = useState("");
  const [entries, setEntries] = useState<Record<string, TreeEntry[]>>({});
  const [err, setErr] = useState<unknown>(null);
  const [file, setFile] = useState<TreeEntry | null>(null);

  const read = useCallback(
    (d: string) =>
      api.tree(groupId, d).then(
        // an unchanged folder keeps its list, so its rows are not drawn again
        (list) => (
          setEntries((e) => (JSON.stringify(e[d]) === JSON.stringify(list) ? e : { ...e, [d]: list })),
          setErr(null)
        ),
        (e) => setErr(e),
      ),
    [api, groupId],
  );
  // the folder shown, read again after every turn (the team may have added or removed files)
  useEffect(() => {
    void read(dir);
  }, [read, dir, runSeq]);

  if (file) return <Preview groupId={groupId} entry={file} cwd={cwd} onBack={() => setFile(null)} />;
  return (
    <Browser
      root={baseName(cwd) || t("title")}
      cwd={cwd}
      dir={dir}
      list={entries[dir]}
      err={err}
      onDir={setDir}
      onFile={setFile}
    />
  );
}

function Browser({
  root,
  cwd,
  dir,
  list,
  err,
  onDir,
  onFile,
}: {
  root: string;
  cwd: string;
  dir: string;
  list: TreeEntry[] | undefined;
  err: unknown;
  onDir: (dir: string) => void;
  onFile: (e: TreeEntry) => void;
}) {
  const { t } = useTranslation("files");
  const host = useRef<HTMLDivElement>(null);
  // where the last navigation came from: the path line grows or shrinks from its old width, the
  // folder name enters from the side it moved toward, the rows arrive one after another
  const moved = useRef<{ width: number; deeper: boolean } | null>(null);
  const go = (next: string) => {
    if (next === dir) return;
    const bar = host.current?.querySelector(".path-line");
    moved.current = { width: bar?.getBoundingClientRect().width ?? 0, deeper: next.length > dir.length };
    onDir(next);
  };
  useLayoutEffect(() => {
    const m = moved.current;
    const el = host.current;
    if (!m || !el || list === undefined) return;
    moved.current = null;
    const bar = el.querySelector<HTMLElement>(".path-line");
    if (bar) {
      animate(bar, [{ width: `${m.width}px` }, { width: `${bar.offsetWidth}px` }]);
      if (dir) arrive(bar.lastElementChild, 12 * (m.deeper ? 1 : -1), 0);
    }
    cascade(el.querySelectorAll(".file-items > *"), 55);
  }, [dir, list]);

  const keys = dir ? dir.split("/") : [];
  const crumb = (label: string, path: string, title?: string) => (
    <button
      key={path}
      type="button"
      className="crumb"
      // the folder shown says where it is and how much is in it
      {...(path === dir && list
        ? tip(`${title ?? label} · ${t("items", { count: list.length })}`)
        : { title: title ?? label })}
      onClick={() => go(path)}
    >
      {label}
    </button>
  );
  const path = (j: number) => keys.slice(0, j + 1).join("/");
  return (
    <div className="browser" ref={host}>
      {/* where it is; the full path and how many items are in the current folder's tip */}
      <div className="folder-head">
        <nav className="path-line" aria-label={t("pathLabel")}>
          {crumb(root, "", cwd)}
          {keys.length > 1 && (
            <details className="ancestors">
              <summary aria-label={t("ancestors")} title={t("ancestors")}>
                <Icon name="more" size={16} />
              </summary>
              <div className="ancestors-menu">{keys.slice(0, -1).map((k, j) => crumb(k, path(j)))}</div>
            </details>
          )}
          {keys.length > 0 && (
            <>
              <Icon name="chevron-right" size={13} />
              {crumb(keys[keys.length - 1], dir)}
            </>
          )}
        </nav>
      </div>
      {err ? (
        <div className="err-msg">{errorText(err) || t("readFailed")}</div>
      ) : list === undefined ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : (
        <div className="file-items" role="list" aria-label={t("treeLabel")}>
          {list.length ? (
            list.map((e) => (
              <button
                key={e.path}
                type="button"
                role="listitem"
                className="file"
                title={e.path}
                onClick={() => (e.dir ? go(e.path) : onFile(e))}
              >
                <Icon name={e.dir ? "folder" : isImage(e.name) ? "image" : "file"} />
                <span className="file-name">{e.name}</span>
                {e.dir ? <Icon name="chevron-right" size={14} /> : <small>{size(e.size)}</small>}
              </button>
            ))
          ) : (
            <small className="file-empty">{dir ? t("emptyFolder") : t("emptyRoot")}</small>
          )}
        </div>
      )}
    </div>
  );
}

function Preview({
  groupId,
  entry,
  cwd,
  onBack,
}: {
  groupId: number;
  entry: TreeEntry;
  cwd: string;
  onBack: () => void;
}) {
  const { t } = useTranslation(["files", "common"]);
  const api = useStore((s) => s.api)!;
  const [data, setData] = useState<FilePreview | { error: unknown } | null>(null);
  useEffect(() => {
    let live = true;
    api.file(groupId, entry.path).then(
      (p) => live && setData(p),
      (e) => live && setData({ error: e }),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, entry.path]);
  const dir = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
  const remote = isRemote(groupId);
  return (
    <Detail
      back={t("back")}
      onBack={onBack}
      title={entry.name}
      sub={[dir.split("/").join(" / "), size(entry.size)].filter(Boolean).join(" · ")}
      actions={
        // a paired computer's file is not on this one: it comes over to Downloads and opens there
        remote ? (
          <button
            type="button"
            className="btn primary"
            onClick={() => void openDownload(api.fileUrl(groupId, entry.path), entry.name)}
          >
            <Icon name="download" />
            {t("download")}
          </button>
        ) : (
          inTauri && (
            <button type="button" className="btn" onClick={() => reveal(`${cwd.replace(/[\\/]+$/, "")}/${entry.path}`)}>
              <Icon name="folder" />
              {isMac ? t("common:action.revealMac") : t("common:action.reveal")}
            </button>
          )
        )
      }
    >
      {data === null ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : "error" in data ? (
        <div className="err-msg">{errorText(data.error)}</div>
      ) : data.text === null ? (
        <div className="panel-quiet">{t("noPreview")}</div>
      ) : (
        <pre className="file-text">{data.text}</pre>
      )}
    </Detail>
  );
}
