// Small shared pieces of the design's forms (design.html#layout "choice controls", detail.js row):
// the "?" help, the switch, a two-column row (label | control) with its inline error, and a
// dialog's footer with the primary action bottom-right and its Ctrl/⌘ Enter keycap.
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";

import { isMac } from "../app/platform";
import { Key } from "./Key";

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

/** label | control, the "?" beside the label, an error under the control (it never moves the row). */
export function FormRow({
  label,
  help,
  error,
  children,
  wide = false,
}: {
  label: ReactNode;
  help?: string;
  error?: string | null;
  children: ReactNode;
  /** the control takes the row's full width under the label (multi-line text) */
  wide?: boolean;
}) {
  const id = useId();
  return (
    <div className={`row-setting form-row ${wide ? "wide" : ""}`}>
      <span className="line form-label" id={id}>
        {label}
        {help && <Help label={typeof label === "string" ? label : ""} text={help} />}
      </span>
      <div className="form-control" role="group" aria-labelledby={id}>
        {children}
        {error && (
          <small className="field-error" role="alert">
            {error}
          </small>
        )}
      </div>
    </div>
  );
}

export interface FootAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}

/** A dialog's footer: the secondary action, then the primary one bottom-right with its keycap. */
export function DialogFoot({
  primary,
  secondary,
  extra,
}: {
  primary: FootAction;
  secondary?: FootAction;
  extra?: ReactNode;
}) {
  return (
    <div className="spread fill">
      <span className="line">{extra}</span>
      <span className="line">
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
        >
          {primary.label}
          <span className="line keys" aria-hidden="true">
            <Key k={isMac ? "⌘" : "Ctrl"} />
            <Key k="↵" />
          </span>
        </button>
      </span>
    </div>
  );
}
