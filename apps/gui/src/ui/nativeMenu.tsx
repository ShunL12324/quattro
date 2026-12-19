// The desktop app never shows the WebView's own page menu (back, reload, save as, print, …). A
// right-click that no Quattro menu took is suppressed, except in a text field, which keeps its native
// cut / copy / paste. On selected text it opens Quattro's menu with 复制 instead.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { actions } from "../lib/store";
import { ContextMenu } from "./Actions";
import { contextAction } from "./contextMenu";

/** Mounted once by the desktop app (App.tsx); listens after every component's own menu. */
export function NativeMenuGuard() {
  const { t } = useTranslation();
  const [copy, setCopy] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      const selected = window.getSelection()?.toString() ?? "";
      const action = contextAction(e.target, e.defaultPrevented, selected);
      if (action === "taken" || action === "native") return;
      e.preventDefault();
      if (action === "copy") setCopy({ x: e.clientX, y: e.clientY, text: selected });
    };
    window.addEventListener("contextmenu", onMenu);
    return () => window.removeEventListener("contextmenu", onMenu);
  }, []);
  if (!copy) return null;
  return (
    <ContextMenu
      label={t("action.copy")}
      items={[
        {
          id: "copy",
          label: t("action.copy"),
          icon: "copy",
          key: "C",
          onSelect: () => void navigator.clipboard.writeText(copy.text).catch((e) => actions.fail(String(e))),
        },
      ]}
      pos={copy}
      onClose={() => setCopy(null)}
    />
  );
}
