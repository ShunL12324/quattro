// The right-click menu of a file a message carries: an attachment under it (chip or image sheet) or a
// file linked in its text (`[name](attachment:…)`). One list for both, so they offer the same things.
import { isMac } from "../../app/platform";
import i18n from "../../i18n";
import { type Api, errorText, inTauri, isRemote } from "../../lib/api";
import { fileName } from "../../lib/format";
import { saveToLibrary } from "../../lib/library";
import { reveal } from "../../lib/reveal";
import { actions } from "../../lib/store";
import { type Action } from "../../ui/Actions";

/**
 * Preview (an image), open with the system's app (a paired computer's file: downloaded first, by
 * `open`), show in its folder (Explorer selects it; on a Mac, Finder), save to the group's library,
 * copy its path. `path` is the file's full path where the group's daemon keeps it.
 */
export function fileMenu({
  api,
  groupId,
  path,
  open,
  preview,
  isVideo = false,
}: {
  api: Api;
  groupId: number;
  path: string;
  open: () => void;
  preview?: () => void;
  isVideo?: boolean;
}): Action[] {
  const remote = isRemote(groupId);
  const t = i18n.t;
  const items: Action[] = [];
  if (preview)
    items.push({
      id: "preview",
      label: isVideo ? t("chat:file.previewVideo") : t("chat:file.preview"),
      icon: isVideo ? "video" : "eye",
      onSelect: preview,
    });
  items.push({
    id: "open",
    label: isVideo ? t("app:viewer.openPlayer") : t("common:action.openDefault"),
    icon: "external",
    onSelect: open,
  });
  // a paired computer's folders are not on this one
  if (inTauri && !remote)
    items.push({
      id: "reveal",
      label: isMac ? t("common:action.revealMac") : t("common:action.reveal"),
      icon: "folder",
      onSelect: () => void reveal(path),
    });
  items.push({
    id: "save",
    label: t("chat:file.save"),
    icon: "library",
    separatorBefore: true,
    onSelect: () => void saveToLibrary(api, groupId, [path]).catch((e) => actions.fail(errorText(e))),
  });
  items.push({
    id: "copy-path",
    label: t("chat:file.copyPath"),
    icon: "copy",
    onSelect: () =>
      void navigator.clipboard
        .writeText(remote ? fileName(path) : path)
        .catch((e) => actions.fail(String((e as Error).message || t("chat:message.copyFailed")))),
  });
  return items;
}
