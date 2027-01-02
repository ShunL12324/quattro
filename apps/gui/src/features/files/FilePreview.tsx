// Full-height file preview page for FilesTab: images, inline video, Markdown documents, and
// numbered source text, with external open / download and folder-sibling stepping.
import { type CSSProperties, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, type FilePreview as FilePreviewData, inTauri, isRemote, type TreeEntry } from "../../lib/api";
import { isImageFile, isVideoFile } from "../../lib/fileKind";
import { fileSize } from "../../lib/format";
import { isMac } from "../../lib/platform";
import { openDownload, openLocal, reveal } from "../../lib/reveal";
import { actions, useStore } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { PaneState } from "../../ui/PaneState";
import { MarkdownBody } from "../chat/Markdown";
import { withoutFrontmatter } from "../library/text";
import { VideoPlayer } from "../media/VideoPlayer";
import { Detail } from "../panel/Detail";
import { type Step } from "../panel/DetailPage";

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

/** Names in a file of the project are not members to call. */
const NOBODY = new Set<string>();

type LoadedFile = FilePreviewData | { error: unknown } | null;

const sizeText = (n: number | null) => (n === null ? "" : fileSize(n));
const ext = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "";
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;

export function FilePreview({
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
  const [data, setData] = useState<LoadedFile>(null);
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
  const loaded = data && !("error" in data) ? data : null;
  const text = loaded ? loaded.text : null;
  const rawUrl = api.fileUrl(groupId, entry.path);
  const openExternal = externalOpener(remote, rawUrl, full, entry.name);
  const openLabel = remote ? t("download") : video ? t("app:viewer.openPlayer") : t("common:action.openDefault");
  // where it is and what it is: its folder, the language (by extension), its size, and that it is read here only
  const kind = picture || video ? ext(entry.name).toUpperCase() : LANGUAGES[ext(entry.name)];
  const sub = [
    [baseName(cwd), ...(dir ? dir.split("/") : [])].join(" / "),
    kind,
    sizeText(loaded ? loaded.size : entry.size),
    t("readOnly"),
  ]
    .filter(Boolean)
    .join(" · ");
  // what cannot be shown here has the button in its place, a video that fails brings its own
  const unseen = loaded !== null && text === null;
  const retry = () => {
    setData(null);
    setTries((n) => n + 1);
  };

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
        <PreviewTools
          full={full}
          remote={remote}
          showOpen={!unseen && !videoError}
          openLabel={openLabel}
          onOpenExternal={openExternal}
        />
      }
    >
      <PreviewBody
        entry={entry}
        rawUrl={rawUrl}
        picture={picture}
        video={video}
        data={data}
        text={text}
        remote={remote}
        openLabel={openLabel}
        onOpenExternal={openExternal}
        onVideoErrorChange={setVideoError}
        onRetry={retry}
      />
    </Detail>
  );
}

function externalOpener(remote: boolean, rawUrl: string, full: string, name: string) {
  if (remote) return () => void openDownload(rawUrl, name);
  if (inTauri) return () => void openLocal(full);
  return undefined;
}

function OpenExternalButton({
  className,
  remote,
  label,
  onClick,
}: {
  className: string;
  remote: boolean;
  label: string;
  onClick?: () => void;
}) {
  if (!onClick) return null;
  return (
    <button type="button" className={className} onClick={onClick}>
      <Icon name={remote ? "download" : "external"} size="inline" />
      {label}
    </button>
  );
}

function PreviewTools({
  full,
  remote,
  showOpen,
  openLabel,
  onOpenExternal,
}: {
  full: string;
  remote: boolean;
  showOpen: boolean;
  openLabel: string;
  onOpenExternal?: () => void;
}) {
  const { t } = useTranslation(["files", "common"]);
  return (
    <>
      {showOpen && (
        <OpenExternalButton className="btn mini ghost" remote={remote} label={openLabel} onClick={onOpenExternal} />
      )}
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
  );
}

function PreviewBody({
  entry,
  rawUrl,
  picture,
  video,
  data,
  text,
  remote,
  openLabel,
  onOpenExternal,
  onVideoErrorChange,
  onRetry,
}: {
  entry: TreeEntry;
  rawUrl: string;
  picture: boolean;
  video: boolean;
  data: LoadedFile;
  text: string | null;
  remote: boolean;
  openLabel: string;
  onOpenExternal?: () => void;
  onVideoErrorChange: (failed: boolean) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation("files");
  if (picture) {
    return (
      <button
        type="button"
        className="file-image-wrap"
        onClick={() => actions.viewImages([{ src: rawUrl, name: entry.name, open: onOpenExternal }])}
      >
        <img src={rawUrl} alt={entry.name} />
      </button>
    );
  }
  if (video) {
    return (
      <VideoPlayer
        key={rawUrl}
        inline
        src={rawUrl}
        name={entry.name}
        openLabel={openLabel}
        onOpenExternal={onOpenExternal}
        onErrorChange={onVideoErrorChange}
      />
    );
  }
  if (data === null) return <PaneState loading text={t("loading")} />;
  if ("error" in data) return <PaneState text={t("fileFailed")} error={data.error} onRetry={onRetry} />;
  if (text === null) {
    return (
      <PaneState text={t("noPreview")}>
        <OpenExternalButton className="btn mini" remote={remote} label={openLabel} onClick={onOpenExternal} />
      </PaneState>
    );
  }
  if (ext(entry.name) === "md") {
    return (
      <div className="doc-text">
        <MarkdownBody text={withoutFrontmatter(text)} names={NOBODY} />
      </div>
    );
  }
  return <Source text={text} />;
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
