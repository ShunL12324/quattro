// Files a message shows where they stand in its text: `![…](attachment:name)` as an image,
// `[…](attachment:name)` as a file chip. The image opens in the built-in viewer, the file with the
// system's app (in a browser: a new tab). Both have the attachments' right-click menu (fileMenu).
import { type KeyboardEvent, type MouseEvent, type ReactNode, useContext, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, inTauri, isRemote } from "../../lib/api";
import { openDownload } from "../../lib/reveal";
import { actions, ChatGroup, getState, useHostEpoch, useStore } from "../../lib/store";
import { ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { fileMenu } from "./fileMenu";

/** The name a stored attachment was given: without the time stamp it is kept under. */
const shownName = (name: string) => name.replace(/^\d{8}-\d{9}-/, "");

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
      await openDownload(url, shownName(name));
      return;
    }
    const { openPath } = await import("@tauri-apps/plugin-opener");
    await openPath(path()).catch((e) => actions.fail(errorText(e)));
  };
  return { api, url, path, open, groupId };
}

/** The file's right-click menu (or Shift+F10 / the menu key on it). */
function useFileMenu(file: ReturnType<typeof useAttachment>, preview?: () => void) {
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

export function InlineImage({ name, alt }: { name: string; alt: string }) {
  const { t } = useTranslation("chat");
  const file = useAttachment(name);
  const view = () => actions.viewImages([{ src: file.url, name: alt || shownName(name), open: file.open }]);
  const { handlers, menu } = useFileMenu(file, view);
  const epoch = useHostEpoch(file.groupId ?? 0);
  return (
    <>
      <button
        type="button"
        className="sheet att-img"
        title={t("file.open", { name: alt || name })}
        onClick={view}
        {...handlers}
      >
        <span className="sheet-preview">
          <img key={epoch} src={file.url} alt={alt} loading="lazy" />
        </span>
        {alt && (
          <span className="sheet-meta">
            <Icon name="image" size={16} />
            <span className="sheet-name">{alt}</span>
          </span>
        )}
      </button>
      {menu}
    </>
  );
}

export function InlineFile({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useTranslation("chat");
  const file = useAttachment(name);
  const { handlers, menu } = useFileMenu(file);
  // the stored name starts with a time stamp; the label is what the message called it
  return (
    <>
      <button
        type="button"
        className="btn ref att-inline"
        title={t("file.open", { name: shownName(name) })}
        onClick={() => void file.open()}
        {...handlers}
      >
        {children}
      </button>
      {menu}
    </>
  );
}
