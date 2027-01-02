// In the rail's foot while a version switch waits for running turns to finish: two lines and a
// button in the wide rail, and a reachable icon button with a menu when the rail is folded.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { actions, useStore } from "../lib/store";
import { type Action, ContextMenu } from "../ui/Actions";
import { tip } from "../ui/tooltip";

/** How long a version switch may take before the sidebar mentions it. */
const SWITCH_QUIET_MS = 10_000;

export function SwitchRow() {
  const { t, i18n } = useTranslation("app");
  const draining = useStore((s) => s.draining && s.connected !== false);
  const names = useStore((s) => s.waitsFor);
  const [asked, setAsked] = useState(false);
  const [shown, setShown] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const compactBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!draining) return;
    const timer = setTimeout(() => setShown(true), SWITCH_QUIET_MS);
    return () => {
      clearTimeout(timer);
      setShown(false);
      setAsked(false);
      setMenu(null);
    };
  }, [draining]);

  if (!shown) return null;

  const list = new Intl.ListFormat(i18n.language, { type: "conjunction" });
  const waiting = names.length ? t("shell.waitsFor", { names: list.format(names) }) : t("shell.drainingShort");
  const title = t("shell.updateReady");
  const compactLabel = `${title} · ${waiting}`;
  const switchNow = () => {
    setAsked(true);
    void actions.switchNow();
  };

  const items: Action[] = names.length
    ? [
        {
          id: "switch-now",
          label: `${t("shell.switchNow")} · ${waiting}`,
          icon: "update",
          disabled: asked,
          onSelect: switchNow,
        },
      ]
    : [];

  return (
    <>
      <div className="switch-row wide" role="status" {...tip(t("shell.draining"))}>
        <div className="switch-head">
          <span className="work-dot switch-dot" aria-hidden="true" />
          <span className="clip">{title}</span>
        </div>
        <p className="switch-wait">{waiting}</p>
        {names.length > 0 && (
          <button
            type="button"
            className="btn mini"
            disabled={asked}
            {...tip(t("shell.switchNowTip"))}
            onClick={switchNow}
          >
            {t("shell.switchNow")}
          </button>
        )}
      </div>

      <button
        ref={compactBtn}
        type="button"
        className="nav-row rail-util switch-compact compact-only"
        aria-haspopup={names.length ? "menu" : undefined}
        aria-expanded={names.length ? !!menu : undefined}
        aria-label={compactLabel}
        {...tip(compactLabel)}
        onClick={(e) => {
          if (!names.length || asked) return;
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: Math.round(r.left), y: Math.round(r.top) });
        }}
      >
        <Icon name="update" size="control" />
        <span className="update-dot" aria-hidden="true" />
      </button>

      {menu && items.length > 0 && (
        <ContextMenu
          label={compactLabel}
          items={items}
          pos={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) compactBtn.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}
