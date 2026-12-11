// The rows of the app settings dialog: a title with help on the left, its control on the right.
export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`switch ${on ? "on" : ""}`}
      onClick={() => onChange(!on)}
    >
      <span className="switch-knob" />
    </button>
  );
}

export function Row({ title, help, children }: { title: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="aset-row">
      <div className="aset-row-txt">
        <span className="aset-row-title">{title}</span>
        {help && <span className="aset-row-help">{help}</span>}
      </div>
      <div className="aset-row-ctl">{children}</div>
    </div>
  );
}
