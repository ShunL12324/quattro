// Small shared pieces of the design's forms (design.html#layout "choice controls", detail.js row):
// the "?" help, the switch, a two-column row (label | control) with its inline error, and a
// dialog's footer with the primary action bottom-right and its Ctrl/⌘ Enter tooltip.
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../lib/platform";
import { tip } from "./tooltip";

/** The "?" next to a label: its text shows on hover, keyboard focus and click (ui/tooltip.ts). */
export function Help({ label, text }: { label: string; text: string }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="field-help center"
      aria-label={t("help.about", { what: label })}
      data-tip
      aria-description={text}
    >
      <span aria-hidden="true">?</span>
    </button>
  );
}

/** An on/off setting that takes effect at once. */
export function Toggle({
  on,
  onChange,
  label,
  disabled,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="toggle"
      disabled={disabled}
      onClick={() => onChange(!on)}
    />
  );
}

/** A form field (design/css/pages.css .sheet-dialog .field): the label column, right-aligned, with
 * its "?"; the control; and under it a short note or the field's error, in place. */
export function Field({
  label,
  htmlFor,
  help,
  note,
  error,
  children,
}: {
  label: string;
  htmlFor?: string;
  help?: string;
  note?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <span className="lbl line">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : label}
        {help && <Help label={label} text={help} />}
      </span>
      {children}
      {Boolean(note || error) && (
        <span className="help line">
          {Boolean(note) && <span>{note}</span>}
          {error && (
            <span role="alert" className="alert">
              {error}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

export interface FootAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}

/** A dialog's foot (design/js/pages/settings.js footer()): the secondary action, then the primary one
 * with Ctrl/⌘ Enter in its tooltip; ui/Dialog puts them at the right end and runs the primary on Ctrl/⌘ Enter. */
export function DialogFoot({ primary, secondary }: { primary: FootAction; secondary?: FootAction }) {
  const submitKey = `${isMac ? "⌘" : "Ctrl"}+Enter`;
  return (
    <>
      {secondary && (
        <button type="button" className="btn ghost" onClick={secondary.onClick} disabled={secondary.disabled}>
          {secondary.label}
        </button>
      )}
      <button
        type="button"
        className="btn primary"
        data-submit
        onClick={primary.onClick}
        disabled={primary.disabled || primary.busy}
        aria-busy={primary.busy || undefined}
        aria-keyshortcuts={isMac ? "Meta+Enter" : "Control+Enter"}
        {...tip(`${primary.label} (${submitKey})`)}
      >
        {primary.label}
      </button>
    </>
  );
}
