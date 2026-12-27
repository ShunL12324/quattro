// Files a message shows where they stand in its text: `![…](attachment:name)` as an image,
// `[…](attachment:name)` as a file chip (videos open in the built-in media viewer; other files
// open with the system's app or download). Both have the attachments' right-click menu (fileMenu).
import { type KeyboardEvent, type MouseEvent, type ReactNode, useContext, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { inTauri, isRemote } from "../../lib/api";
import { isVideoFile } from "../../lib/fileKind";
import { openDownload, openLocal } from "../../lib/reveal";
import { actions, ChatGroup, getState, useHostEpoch, useStore } from "../../lib/store";
import { ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { chatInlineKey, ChatMessageContext, chatUrlKey, shownAttachmentName } from "../media/chatMedia";
import { fileMenu } from "./fileMenu";

function useAttachment(name: string) {
  const api = useStore((s) => s.api);
  const chat = useContext(ChatGroup);
  // its id, not the group: the group object changes with every message (its unread count)
  const groupId = useStore((s) => s.groups.find((g) => g.id === (chat ?? s.active))?.id);
  const url = api && groupId !== undefined ? api.attachmentNamed(groupId, name) : "";
  // where the group's daemon keeps it
  const path = () => {
    const cwd = getState().groups.find((g) => g.id === groupId)?.cwd ?? "";
    return `${cwd.replace(/[\\/]+$/, "")}/.quattro/attachments/${name}`;
  };
  const open = async () => {
    if (groupId === undefined) return;
    // in a browser, or a paired computer's file (it is not on this one): downloaded first
    if (!inTauri || isRemote(groupId)) {
      await openDownload(url, shownAttachmentName(name));
      return;
    }
    await openLocal(path());
  };
  return { api, url, path, open, groupId };
}

/** The file's right-click menu (or Shift+F10 / the menu key on it). */
function useFileMenu(file: ReturnType<typeof useAttachment>, preview?: () => void, isVideo = false) {
  const { t } = useTranslation("chat");
  const [pos, setPos] = useState<{ x: number; y: number; back: HTMLElement } | null>(null);
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setPos({ x: e.clientX, y: e.clientY, back: e.currentTarget });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!isContextMenuKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setPos({ ...anchorFromElement(e.currentTarget), back: e.currentTarget });
  };
  const menu = pos && file.api && file.groupId !== undefined && (
    <ContextMenu
      label={t("file.actions")}
      items={fileMenu({
        api: file.api,
        groupId: file.groupId,
        path: file.path(),
        open: () => void file.open(),
        preview,
        isVideo,
      })}
      pos={pos}
      onClose={(refocus) => {
        setPos(null);
        if (refocus) pos.back.focus({ preventScroll: true });
      }}
    />
  );
  return { handlers: { onContextMenu, onKeyDown }, menu };
}

function originOf(groupId: number | undefined, messageId: number | null) {
  if (groupId === undefined || messageId === null) return undefined;
  return getState().messages[groupId]?.find((m) => m.id === messageId);
}

export function InlineImage({ name, alt }: { name: string; alt: string }) {
  const { t } = useTranslation("chat");
  const file = useAttachment(name);
  const messageId = useContext(ChatMessageContext);
  const video = isVideoFile(name);
  const view = () => {
    const msg = originOf(file.groupId, messageId);
    const fallback = {
      key: messageId !== null ? chatInlineKey(messageId, name) : undefined,
      src: file.url,
      name: alt || shownAttachmentName(name),
      kind: video ? ("video" as const) : ("image" as const),
      sender: msg?.sender,
      createdAt: msg?.created_at,
      open: () => void file.open(),
    };
    if (file.groupId !== undefined && messageId !== null)
      actions.viewChatMedia(file.groupId, chatInlineKey(messageId, name), fallback);
    else actions.viewImages([fallback]);
  };
  const { handlers, menu } = useFileMenu(file, view, video);
  const epoch = useHostEpoch(file.groupId ?? 0);
  return (
    <>
      <button
        type="button"
        className="sheet att-img"
        {...tip(t("file.open", { name: alt || name }))}
        onClick={view}
        {...handlers}
      >
        <span className="sheet-preview">
          <img key={epoch} src={file.url} alt={alt} loading="lazy" />
        </span>
        {alt && (
          <span className="sheet-meta">
            <Icon name={video ? "video" : "image"} size={16} />
            <span className="sheet-name">{alt}</span>
          </span>
        )}
      </button>
      {menu}
    </>
  );
}

export function InlineExternalImage({ src, alt }: { src: string; alt: string }) {
  const { t } = useTranslation("chat");
  const chat = useContext(ChatGroup);
  const messageId = useContext(ChatMessageContext);
  const groupId = useStore((s) => s.groups.find((g) => g.id === (chat ?? s.active))?.id);
  const view = () => {
    const msg = originOf(groupId, messageId);
    const fallback = {
      key: messageId !== null ? chatUrlKey(messageId, src) : undefined,
      src,
      name: alt || src,
      kind: "image" as const,
      sender: msg?.sender,
      createdAt: msg?.created_at,
    };
    if (groupId !== undefined && messageId !== null)
      actions.viewChatMedia(groupId, chatUrlKey(messageId, src), fallback);
    else actions.viewImages([fallback]);
  };
  return (
    <button type="button" className="sheet att-img" {...tip(t("file.open", { name: alt || src }))} onClick={view}>
      <span className="sheet-preview">
        <img src={src} alt={alt} loading="lazy" />
      </span>
    </button>
  );
}

export function InlineFile({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useTranslation("chat");
  const file = useAttachment(name);
  const messageId = useContext(ChatMessageContext);
  const video = isVideoFile(name);
  const viewVideo = () => {
    const msg = originOf(file.groupId, messageId);
    const fallback = {
      key: messageId !== null ? chatInlineKey(messageId, name) : undefined,
      src: file.url,
      name: shownAttachmentName(name),
      kind: "video" as const,
      sender: msg?.sender,
      createdAt: msg?.created_at,
      open: () => void file.open(),
    };
    if (file.groupId !== undefined && messageId !== null)
      actions.viewChatMedia(file.groupId, chatInlineKey(messageId, name), fallback);
    else actions.viewImages([fallback]);
  };
  const { handlers, menu } = useFileMenu(file, video ? viewVideo : undefined, video);
  // the stored name starts with a time stamp; the label is what the message called it
  return (
    <>
      <button
        type="button"
        className="btn ref att-inline"
        {...tip(t("file.open", { name: shownAttachmentName(name) }))}
        onClick={() => (video ? viewVideo() : void file.open())}
        {...handlers}
      >
        {children}
      </button>
      {menu}
    </>
  );
}
