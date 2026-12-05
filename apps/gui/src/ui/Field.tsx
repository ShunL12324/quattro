// Text input that saves on blur / Enter.
import { useState } from "react";

/** Text input that saves on blur / Enter, not on every keystroke. Reverts if saving fails. */
export function Field({
  value,
  onSave,
  mono = false,
  num = false,
  area = false,
  placeholder,
}: {
  value: string;
  onSave: (v: string) => Promise<boolean> | void;
  mono?: boolean;
  num?: boolean;
  area?: boolean;
  placeholder?: string;
}) {
  const [v, setV] = useState(value);
  // a new value from outside (saved elsewhere, reloaded) replaces the draft
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setV(value);
  }
  const commit = async () => {
    const next = area ? v : v.trim();
    if (next === value) {
      if (v !== value) setV(value);
      return;
    }
    if (num) {
      const n = Number(next);
      if (!next || !Number.isFinite(n) || n < 0) {
        setV(value);
        return;
      }
      const normalized = String(Math.round(n));
      setV(normalized);
      if (normalized === value) return;
      if ((await onSave(normalized)) === false) setV(value);
      return;
    }
    setV(next);
    if ((await onSave(next)) === false) setV(value);
  };
  return area ? (
    <textarea
      className="textarea"
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => void commit()}
    />
  ) : (
    <input
      className={`input ${mono ? "input--mono" : ""} ${num ? "input--num" : ""}`}
      value={v}
      title={v || undefined}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) =>
        e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && e.currentTarget.blur()
      }
    />
  );
}
