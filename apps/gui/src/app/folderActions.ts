import type { TFunction } from "i18next";

import { type Group, inTauri } from "../lib/api";
import { openFolder } from "../lib/reveal";
import { actions } from "../lib/store";
import type { Action } from "../ui/Actions";

/** What can be done with a project's folder: open it (on this computer only), copy its path. */
export const folderActions = (g: Group, t: TFunction<"app">, onCopied?: () => void): Action[] => {
  if (!g.cwd) return [];
  const copy: Action = {
    id: "copy-path",
    label: t("header.copyPath"),
    icon: "copy",
    key: "C",
    onSelect: () =>
      void navigator.clipboard.writeText(g.cwd).then(
        () => onCopied?.(),
        (e: unknown) => actions.fail(t("header.copyFailed", { error: String(e) })),
      ),
  };
  if (g.host !== undefined || !inTauri) return [copy];
  return [
    {
      id: "open-folder",
      label: t("header.openFolder"),
      icon: "folder-open",
      key: "O",
      onSelect: () => void openFolder(g.cwd),
    },
    copy,
  ];
};
