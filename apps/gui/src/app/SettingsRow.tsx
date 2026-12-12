// The rows of the settings dialogs (design/js/pages/detail.js row(): .row-setting): a title with
// help under it on the left, its control on the right; rows in a block are divided by a hairline.
import type { ReactNode } from "react";

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="toggle"
      onClick={() => onChange(!on)}
    />
  );
}

export function Row({ title, help, children }: { title: ReactNode; help?: ReactNode; children?: ReactNode }) {
  return (
    <div className="row-setting">
      <div className="row-setting-txt">
        <span className="aset-row-title">{title}</span>
        {help && <small className="aset-row-help">{help}</small>}
      </div>
      {children}
    </div>
  );
}
