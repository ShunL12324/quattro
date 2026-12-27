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

interface AttachmentMenuState {
  path: string;
  mediaKind: "image" | "video" | null;
  pos: { x: number; y: number };
  returnEl: HTMLElement | null;
}

function menuEvents(path: string, mediaKind: "image" | "video" | null, onMenu: (menu: AttachmentMenuState) => void) {
  return {
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      onMenu({ path, mediaKind, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (!isContextMenuKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      onMenu({ path, mediaKind, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
    },
  };
}

function ImageAttachment({
  path,
  url,
  epoch,
  onOpen,
  onMenu,
}: {
  path: string;
  url: string;
  epoch: string;
  onOpen: () => void;
  onMenu: (menu: AttachmentMenuState) => void;
}) {
  const { t } = useTranslation("chat");
  return (
    <div className="attachment">
      <button
        type="button"
        className="sheet"
        {...tip(t("file.open", { name: fileName(path) }))}
        onClick={onOpen}
        {...menuEvents(path, "image", onMenu)}
      >
        <span className="sheet-preview">
          <img key={epoch} src={url} alt={fileName(path)} loading="lazy" />
        </span>
        <span className="sheet-meta">
          <Icon name="image" size={16} />
          <span className="sheet-name">{fileName(path)}</span>
        </span>
      </button>
    </div>
  );
}

function VideoAttachment({
  path,
  url,
  epoch,
  onOpen,
  onMenu,
}: {
  path: string;
  url: string;
  epoch: string;
  onOpen: () => void;
  onMenu: (menu: AttachmentMenuState) => void;
}) {
  const { t } = useTranslation("chat");
  return (
    <div className="attachment">
      <button
        type="button"
        className="sheet is-video"
        {...tip(t("file.open", { name: fileName(path) }))}
        onClick={onOpen}
        {...menuEvents(path, "video", onMenu)}
      >
        <span className="sheet-preview">
          <video
            key={epoch}
            src={`${url}#t=0.1`}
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
          <KindIcon name={path} size={16} />
          <span className="sheet-name">{fileName(path)}</span>
        </span>
      </button>
    </div>
  );
}

function OtherFileChip({
  path,
  onOpen,
  onMenu,
}: {
  path: string;
  onOpen: () => void;
  onMenu: (menu: AttachmentMenuState) => void;
}) {
  const { t } = useTranslation("chat");
  return (
    <button
      type="button"
      className="msg-file-chip"
      {...tip(t("file.open", { name: path }))}
      onClick={onOpen}
      {...menuEvents(path, null, onMenu)}
    >
      <span className="msg-file-mark">
        <KindIcon name={path} size={16} />
      </span>
      <span className="msg-file-name clip">{fileName(path)}</span>
      <span className="msg-file-open">
        <Icon name="external" size={14} />
      </span>
    </button>
  );
}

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
  const [menu, setMenu] = useState<AttachmentMenuState | null>(null);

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
            <ImageAttachment
              key={p}
              path={p}
              url={api.attachmentUrl(groupId, p)}
              epoch={epoch}
              onOpen={() => viewMedia(p, "image")}
              onMenu={setMenu}
            />
          ))}
          {/* a video shows its first frame and opens in the built-in media viewer (muted) */}
          {videos.map((p) => (
            <VideoAttachment
              key={p}
              path={p}
              url={api.attachmentUrl(groupId, p)}
              epoch={epoch}
              onOpen={() => viewMedia(p, "video")}
              onMenu={setMenu}
            />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="msg-file-row">
          {others.map((p) => (
            <OtherFileChip key={p} path={p} onOpen={() => void open(p)} onMenu={setMenu} />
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
