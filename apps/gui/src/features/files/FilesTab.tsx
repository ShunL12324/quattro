// The 文件 tab: the group's folder as a tree. A folder's entries are read when it is opened (and read
// again after each turn, so what the team adds shows up); a file opens as a read-only preview.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../../app/platform";
import { Icon } from "../../design";
import { currentLocale } from "../../i18n";
import { type FilePreview, inTauri, type TreeEntry } from "../../lib/api";
import { reveal } from "../../lib/reveal";
import { useStore } from "../../lib/store";
import { Detail } from "../panel/Detail";

/** A file size with the locale's digits (the units are the same everywhere). */
const size = (n: number | null) => {
  if (n === null) return "";
  const num = (v: number) => new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 1 }).format(v);
  return n < 1024 ? `${num(n)} B` : n < 1024 * 1024 ? `${num(n / 1024)} KB` : `${num(n / 1048576)} MB`;
};

export function FilesTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("files");
  const api = useStore((s) => s.api)!;
  const runSeq = useStore((s) => s.runSeq);
  const cwd = useStore((s) => s.groups.find((g) => g.id === groupId)?.cwd ?? "");
  // folder path ("" = the group's folder) -> its entries, for the folders read so far
  const [entries, setEntries] = useState<Record<string, TreeEntry[]>>({});
  const [open, setOpen] = useState<Set<string>>(() => new Set([""]));
  const [err, setErr] = useState("");
  const [file, setFile] = useState<TreeEntry | null>(null);

  const read = useCallback(
    (dir: string) =>
      api.tree(groupId, dir).then(
        (list) => setEntries((e) => ({ ...e, [dir]: list })),
        (e) => setErr(String((e as Error).message) || t("readFailed")),
      ),
    [api, groupId, t],
  );
  // the open folders, read again after every turn (the team may have added or removed files)
  const openKey = [...open].join("\n");
  useEffect(() => {
    for (const dir of openKey.split("\n")) void read(dir);
  }, [read, openKey, runSeq]);

  const toggle = (dir: string) =>
    setOpen((o) => {
      const next = new Set(o);
      // closing a folder closes what is open inside it
      if (next.has(dir)) {
        for (const d of [...next]) if (d === dir || d.startsWith(`${dir}/`)) next.delete(d);
      } else next.add(dir);
      return next;
    });

  if (file) return <Preview groupId={groupId} entry={file} cwd={cwd} onBack={() => setFile(null)} />;

  const rows = (dir: string, depth: number): React.ReactNode =>
    (entries[dir] ?? []).map((e) => (
      <li key={e.path} role="treeitem" aria-expanded={e.dir ? open.has(e.path) : undefined}>
        <button
          className={`tree-row ${e.dir ? "is-dir" : ""} ${e.dir && open.has(e.path) ? "is-open" : ""}`}
          style={{ paddingInlineStart: 8 + depth * 14 }}
          title={e.path}
          onClick={() => (e.dir ? toggle(e.path) : setFile(e))}
        >
          {e.dir ? <Icon name="chevron-right" size={12} /> : <span className="tree-gap" aria-hidden />}
          <Icon name={e.dir ? "folder" : "file"} size={14} />
          <span className="tree-name">{e.name}</span>
          {!e.dir && <span className="tree-size">{size(e.size)}</span>}
        </button>
        {e.dir && open.has(e.path) && (
          <ul role="group">
            {entries[e.path] === undefined ? (
              <li className="tree-quiet" style={{ paddingInlineStart: 30 + depth * 14 }}>
                {t("loading")}
              </li>
            ) : entries[e.path].length ? (
              rows(e.path, depth + 1)
            ) : (
              <li className="tree-quiet" style={{ paddingInlineStart: 30 + depth * 14 }}>
                {t("emptyFolder")}
              </li>
            )}
          </ul>
        )}
      </li>
    ));

  return (
    <div className="ptab-body file-tab">
      <p className="ptab-note mono" title={cwd}>
        {cwd}
      </p>
      {err ? (
        <div className="err-msg">{err}</div>
      ) : entries[""] === undefined ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : entries[""].length ? (
        <ul className="tree" role="tree" aria-label={t("treeLabel")}>
          {rows("", 0)}
        </ul>
      ) : (
        <div className="panel-quiet">{t("emptyRoot")}</div>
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
  const { t } = useTranslation("files");
  const api = useStore((s) => s.api)!;
  const [data, setData] = useState<FilePreview | string | null>(null);
  useEffect(() => {
    let live = true;
    api.file(groupId, entry.path).then(
      (p) => live && setData(p),
      (e) => live && setData(String((e as Error).message)),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, entry.path]);
  const dir = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
  return (
    <Detail
      back={t("back")}
      onBack={onBack}
      title={<span className="mono">{entry.name}</span>}
      sub={
        <span className="mono">
          {dir ? `${dir}/` : "./"} · {size(entry.size)}
        </span>
      }
      tools={
        inTauri && (
          <button
            className="btn btn--sm btn--ghost"
            onClick={() => reveal(`${cwd.replace(/[\\/]+$/, "")}/${entry.path}`)}
          >
            <Icon name="folder" size={14} />
            {isMac ? t("revealMac") : t("reveal")}
          </button>
        )
      }
    >
      {data === null ? (
        <div className="panel-quiet">{t("loading")}</div>
      ) : typeof data === "string" ? (
        <div className="err-msg">{data}</div>
      ) : data.text === null ? (
        <div className="panel-quiet">{t("noPreview")}</div>
      ) : (
        <pre className="code-view">
          {data.text.split("\n").map((line, i) => (
            <span className="code-line" key={i}>
              <span className="code-no">{i + 1}</span>
              {line || " "}
            </span>
          ))}
        </pre>
      )}
    </Detail>
  );
}
