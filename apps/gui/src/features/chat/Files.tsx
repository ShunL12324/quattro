// Attachments under a message (the boss's uploads and what members post with `--attach`):
// images and videos open in the built-in media viewer; other files open with the system app (or download).
// Secondary actions (save to library, reveal in folder, copy path, open externally) live in each
// attachment's right-click ContextMenu instead of floating over media corners on hover.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { inTauri, isRemote } from "../../lib/api";
import { isImageFile, isVideoFile } from "../../lib/fileKind";
import { fileName } from "../../lib/format";
import { openDownload, openLocal } from "../../lib/reveal";
import { actions, useHostEpoch, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { KindIcon } from "../../ui/KindIcon";
import { tip } from "../../ui/tooltip";
import { chatAttachmentKey } from "../media/chatMedia";
import { fileMenu } from "./fileMenu";

export function Files({
  paths,
  groupId,
  messageId,
  sender,
  createdAt,
}: {
  paths: string[];
  groupId: number;
  messageId: number;
  sender: string;
  createdAt: string;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const api = useStore((s) => s.api);
  const epoch = useHostEpoch(groupId);
  const [menu, setMenu] = useState<{
    path: string;
    mediaKind: "image" | "video" | null;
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
    await openLocal(p);
  };

  const images = paths.filter(isImageFile);
  const videos = paths.filter(isVideoFile);
  const others = paths.filter((p) => !isImageFile(p) && !isVideoFile(p));
  const mediaCount = images.length + videos.length;

  const viewMedia = (p: string, kind: "image" | "video") =>
    actions.viewChatMedia(groupId, chatAttachmentKey(messageId, p), {
      key: chatAttachmentKey(messageId, p),
      src: api.attachmentUrl(groupId, p),
      name: fileName(p),
      kind,
      sender,
      createdAt,
      open: () => void open(p),
    });

  const menuItems: Action[] = menu
    ? fileMenu({
        api,
        groupId,
        path: menu.path,
        open: () => void open(menu.path),
        preview: menu.mediaKind ? () => viewMedia(menu.path, menu.mediaKind!) : undefined,
        isVideo: menu.mediaKind === "video",
      })
    : [];

  return (
    <div className="msg-files">
      {mediaCount > 0 && (
        <div className={mediaCount > 1 ? "msg-media msg-media--grid" : "msg-media"}>
          {images.map((p) => (
            <div className="attachment" key={p}>
              <button
                type="button"
                className="sheet"
                {...tip(t("file.open", { name: fileName(p) }))}
                onClick={() => viewMedia(p, "image")}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setMenu({
                    path: p,
                    mediaKind: "image",
                    pos: { x: e.clientX, y: e.clientY },
                    returnEl: e.currentTarget,
                  });
                }}
                onKeyDown={(e) => {
                  if (!isContextMenuKey(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setMenu({
                    path: p,
                    mediaKind: "image",
                    pos: anchorFromElement(e.currentTarget),
                    returnEl: e.currentTarget,
                  });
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
          {/* a video shows its first frame and opens in the built-in media viewer (muted) */}
          {videos.map((p) => (
            <div className="attachment" key={p}>
              <button
                type="button"
                className="sheet is-video"
                {...tip(t("file.open", { name: fileName(p) }))}
                onClick={() => viewMedia(p, "video")}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setMenu({
                    path: p,
                    mediaKind: "video",
                    pos: { x: e.clientX, y: e.clientY },
                    returnEl: e.currentTarget,
                  });
                }}
                onKeyDown={(e) => {
                  if (!isContextMenuKey(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setMenu({
                    path: p,
                    mediaKind: "video",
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
                  <span className="sheet-play" aria-hidden="true" data-layout-ignore>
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
        </div>
      )}
      {others.length > 0 && (
        <div className="msg-file-row">
          {others.map((p) => (
            <button
              type="button"
              className="msg-file-chip"
              key={p}
              {...tip(t("file.open", { name: p }))}
              onClick={() => void open(p)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ path: p, mediaKind: null, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
              }}
              onKeyDown={(e) => {
                if (!isContextMenuKey(e)) return;
                e.preventDefault();
                e.stopPropagation();
                setMenu({
                  path: p,
                  mediaKind: null,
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
