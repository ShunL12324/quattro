// Files a message shows where they stand in its text: `![…](attachment:name)` as an image,
// `[…](attachment:name)` as a file chip. The image opens in the built-in viewer, the file with the
// system's app (in a browser: a new tab).
import { type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, inTauri, isRemote } from "../../lib/api";
import { openDownload } from "../../lib/reveal";
import { actions, ChatGroup, getState, useHostEpoch, useStore } from "../../lib/store";

function useAttachment(name: string) {
  const api = useStore((s) => s.api);
  const chat = useContext(ChatGroup);
  // its id, not the group: the group object changes with every message (its unread count)
  const groupId = useStore((s) => s.groups.find((g) => g.id === (chat ?? s.active))?.id);
  const url = api && groupId !== undefined ? api.attachmentNamed(groupId, name) : "";
  const open = async () => {
    if (groupId === undefined) return;
    // in a browser, or a paired computer's file (it is not on this one): downloaded first
    if (!inTauri || isRemote(groupId)) {
      await openDownload(url, name.replace(/^\d{8}-\d{9}-/, ""));
      return;
    }
    const { openPath } = await import("@tauri-apps/plugin-opener");
    const cwd = getState().groups.find((g) => g.id === groupId)?.cwd ?? "";
    const path = `${cwd.replace(/[\\/]+$/, "")}/.quattro/attachments/${name}`;
    await openPath(path).catch((e) => actions.fail(errorText(e)));
  };
  return { url, open, groupId };
}

export function InlineImage({ name, alt }: { name: string; alt: string }) {
  const { t } = useTranslation("chat");
  const { url, open, groupId } = useAttachment(name);
  const epoch = useHostEpoch(groupId ?? 0);
  return (
    <button
      type="button"
      className="sheet att-img"
      title={t("file.open", { name: alt || name })}
      onClick={() => actions.viewImages([{ src: url, name: alt || name.replace(/^\d{8}-\d{9}-/, ""), open }])}
    >
      <span className="sheet-preview">
        <img key={epoch} src={url} alt={alt} loading="lazy" />
      </span>
      {alt && (
        <span className="sheet-meta">
          <Icon name="image" size={16} />
          <span className="sheet-name">{alt}</span>
        </span>
      )}
    </button>
  );
}

export function InlineFile({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useTranslation("chat");
  const { open } = useAttachment(name);
  // the stored name starts with a time stamp; the label is what the message called it
  return (
    <button
      type="button"
      className="btn ref att-inline"
      title={t("file.open", { name: name.replace(/^\d{8}-\d{9}-/, "") })}
      onClick={open}
    >
      {children}
    </button>
  );
}
