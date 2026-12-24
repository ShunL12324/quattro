import { type ReactNode, useId } from "react";

import { Layer } from "./layer.tsx";

/** A small window over the page, with a form in it. Escape is `onClose`; Enter in a field is `onSubmit`. */
export function Dialog(p: {
  title: string;
  children: ReactNode;
  /** What to do with it, the main thing last. `start`: what stands apart from that, on the other side. */
  actions: ReactNode;
  start?: ReactNode;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const title = useId();
  return (
    <Layer className="dialog" labelledBy={title} onClose={p.onClose}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          p.onSubmit();
        }}
      >
        <h3 id={title}>{p.title}</h3>
        {p.children}
        <footer>
          {p.start}
          <div>{p.actions}</div>
        </footer>
      </form>
    </Layer>
  );
}

/** Why something was not done, or what follows if it is. */
export function Notice(p: { tone?: "error" | "warn" | "plain"; children: ReactNode }) {
  return (
    <p className="notice" data-tone={p.tone ?? "plain"} role={p.tone === "error" ? "alert" : undefined}>
      {p.children}
    </p>
  );
}

/** A label and its control. `error` takes the place of `note`. */
export function Field(p: { label: string; note?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div className="field" role="group" aria-label={p.label}>
      <span>{p.label}</span>
      <div>
        {p.children}
        {p.error ? <Notice tone="error">{p.error}</Notice> : p.note && <Notice>{p.note}</Notice>}
      </div>
    </div>
  );
}

/** One line of text. */
export function TextInput(p: {
  label: string;
  value: string;
  placeholder?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <input
      type="text"
      className="input"
      value={p.value}
      placeholder={p.placeholder}
      aria-label={p.label}
      aria-invalid={p.invalid}
      autoFocus={p.autoFocus}
      autoComplete="off"
      spellCheck={false}
      onChange={(e) => p.onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        // Enter that ends an IME composition is not a wish to send.
        if (!e.nativeEvent.isComposing && e.keyCode !== 229) e.currentTarget.form?.requestSubmit();
      }}
    />
  );
}

/** One of a few, all in sight. */
export function Choice<T extends string>(p: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div className="choice" role="radiogroup" aria-label={p.label}>
      {p.options.map((o) => (
        <label key={o.value}>
          <input
            type="radio"
            name={name}
            checked={o.value === p.value}
            disabled={o.disabled}
            onChange={() => p.onChange(o.value)}
          />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

/** One of many. */
export function Select(p: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  active?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <select
      className="select"
      aria-label={p.label}
      data-active={p.active || undefined}
      value={p.value}
      onChange={(e) => p.onChange(e.target.value)}
    >
      {p.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** On or off, at once. */
export function Switch(p: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className="switch"
      aria-label={p.label}
      checked={p.checked}
      disabled={p.disabled}
      onChange={(e) => p.onChange(e.target.checked)}
    />
  );
}

/** The settings page's column. */
export function Settings(p: { children: ReactNode }) {
  return <div data-settings>{p.children}</div>;
}

export function SettingGroup(p: { title: string; children: ReactNode }) {
  return (
    <section aria-label={p.title}>
      <h3>{p.title}</h3>
      {p.children}
    </section>
  );
}

/** What it is on the left, its control or state on the right. */
export function SettingRow(p: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        <b>{p.label}</b>
        {p.note && <small>{p.note}</small>}
      </div>
      {p.children}
    </div>
  );
}

/** What a setting is, when it cannot be changed. */
export function Value(p: { children: ReactNode }) {
  return <span className="value">{p.children}</span>;
}

/** Whether something can be used: lit, or dark with what is missing. */
export function Ready(p: { ok: boolean; children: ReactNode }) {
  return (
    <span className="ready" data-ok={p.ok}>
      <span>{p.children}</span>
      <i className="bead" data-stage={p.ok ? "done" : "waiting"} />
    </span>
  );
}

/** A QR code from an SVG drawing, always dark on white so a phone can scan it in both themes. */
export function QrCode(p: { svg: string; alt: string }) {
  return <img className="qr" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.svg)}`} alt={p.alt} />;
}

/** An inline form inside a settings section (for example, entering a verification code). */
export function SettingForm(p: { onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      className="setting-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        p.onSubmit();
      }}
    >
      {p.children}
    </form>
  );
}
