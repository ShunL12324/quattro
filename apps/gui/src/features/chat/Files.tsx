// Attachments under a message (the boss's uploads and what members post with `--attach`):
// images open in the built-in viewer; other files open with the system app (or download).
// Secondary actions (save to library, reveal in folder, copy path, open externally) live in each
// attachment's right-click ContextMenu instead of floating over image corners on hover.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, inTauri, isRemote } from "../../lib/api";
import { fileName } from "../../lib/format";
import { openDownload } from "../../lib/reveal";
import { actions, useHostEpoch, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { KindIcon } from "../../ui/KindIcon";
import { fileMenu } from "./fileMenu";

const isImage = (p: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p);
const isVideo = (p: string) => /\.(mp4|m4v|mov|webm)$/i.test(p);

export function Files({ paths, groupId }: { paths: string[]; groupId: number }) {
  const { t } = useTranslation(["chat", "common"]);
  const api = useStore((s) => s.api);
  const epoch = useHostEpoch(groupId);
  const [menu, setMenu] = useState<{
    path: string;
    imageIndex: number | null;
    pos: { x: number; y: number };
    returnEl: HTMLElement | null;
  } | null>(null);

  if (!paths.length || !api) return null;
  const remote = isRemote(groupId);

  const open = async (p: string) => {
    if (!inTauri || remote) {
      await openDownload(api.attachmentUrl(groupId, p), fileName(p));
      return;
    }
    const { openPath } = await import("@tauri-apps/plugin-opener");
    await openPath(p).catch((e) => actions.fail(errorText(e)));
  };

  const images = paths.filter(isImage);
  const videos = paths.filter(isVideo);
  const others = paths.filter((p) => !isImage(p) && !isVideo(p));

  const viewImage = (index: number) =>
    actions.viewImages(
      images.map((q) => ({
        src: api.attachmentUrl(groupId, q),
        name: fileName(q),
        open: () => void open(q),
      })),
      index,
    );

  const menuItems: Action[] = menu
    ? fileMenu({
        api,
        groupId,
        path: menu.path,
        open: () => void open(menu.path),
        preview: menu.imageIndex !== null ? () => viewImage(menu.imageIndex!) : undefined,
      })
    : [];

  return (
    <div className="msg-files">
      {images.map((p, i) => (
        <div className="attachment" key={p}>
          <button
            type="button"
            className="sheet"
            title={t("file.open", { name: fileName(p) })}
            onClick={() => viewImage(i)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ path: p, imageIndex: i, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
            }}
            onKeyDown={(e) => {
              if (!isContextMenuKey(e)) return;
              e.preventDefault();
              e.stopPropagation();
              setMenu({ path: p, imageIndex: i, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
            }}
          >
            <span className="sheet-preview">
              <img key={epoch} src={api.attachmentUrl(groupId, p)} alt={fileName(p)} loading="lazy" />
            </span>
            <span className="sheet-meta">
              <Icon name="image" size={16} />
              <span className="sheet-name">{fileName(p)}</span>
            </span>
          </button>
        </div>
      ))}
      {/* a video shows its first frame; it plays in the system's player */}
      {videos.map((p) => (
        <div className="attachment" key={p}>
          <button
            type="button"
            className="sheet is-video"
            title={t("file.open", { name: fileName(p) })}
            onClick={() => void open(p)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ path: p, imageIndex: null, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
            }}
            onKeyDown={(e) => {
              if (!isContextMenuKey(e)) return;
              e.preventDefault();
              e.stopPropagation();
              setMenu({
                path: p,
                imageIndex: null,
                pos: anchorFromElement(e.currentTarget),
                returnEl: e.currentTarget,
              });
            }}
          >
            <span className="sheet-preview">
              <video
                key={epoch}
                src={`${api.attachmentUrl(groupId, p)}#t=0.1`}
                preload="metadata"
                muted
                playsInline
                tabIndex={-1}
                aria-hidden="true"
              />
              <span className="sheet-play" aria-hidden="true">
                <Icon name="play" size={18} />
              </span>
            </span>
            <span className="sheet-meta">
              <KindIcon name={p} size={16} />
              <span className="sheet-name">{fileName(p)}</span>
            </span>
          </button>
        </div>
      ))}
      {others.length > 0 && (
        <div className="msg-file-row">
          {others.map((p) => (
            <button
              type="button"
              className="msg-file-chip"
              key={p}
              title={t("file.open", { name: p })}
              onClick={() => void open(p)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ path: p, imageIndex: null, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
              }}
              onKeyDown={(e) => {
                if (!isContextMenuKey(e)) return;
                e.preventDefault();
                e.stopPropagation();
                setMenu({
                  path: p,
                  imageIndex: null,
                  pos: anchorFromElement(e.currentTarget),
                  returnEl: e.currentTarget,
                });
              }}
            >
              <span className="msg-file-mark">
                <KindIcon name={p} size={16} />
              </span>
              <span className="msg-file-name clip">{fileName(p)}</span>
              <span className="msg-file-open">
                <Icon name="external" size={14} />
              </span>
            </button>
          ))}
        </div>
      )}
      {menu && (
        <ContextMenu
          label={t("file.actions")}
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
