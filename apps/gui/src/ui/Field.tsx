// Text input that saves on blur / Enter.
import { useState } from "react";

import { tip } from "./tooltip";

/** Text input that saves on blur / Enter, not on every keystroke. Reverts if saving fails. */
export function Field({
  value,
  onSave,
  mono = false,
  num = false,
  area = false,
  placeholder,
  validate,
  onError,
}: {
  value: string;
  onSave: (v: string) => Promise<boolean> | void;
  mono?: boolean;
  num?: boolean;
  area?: boolean;
  placeholder?: string;
  /** What is wrong with a value (null: nothing); a wrong value is not saved and stays to be fixed. */
  validate?: (v: string) => string | null;
  /** The current problem, to show beside the field (design: in-place feedback). */
  onError?: (error: string | null) => void;
}) {
  const [v, setV] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const check = (next: string) => {
    const problem = validate?.(next) ?? null;
    setInvalid(!!problem);
    onError?.(problem);
    return !problem;
  };
  // a new value from outside (saved elsewhere, reloaded) replaces the draft
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setV(value);
  }
  const commit = async () => {
    const next = area ? v : v.trim();
    if (!check(next)) return;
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
      className="input"
      data-saves=""
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => void commit()}
    />
  ) : (
    <input
      className={`input ${mono ? "input--mono" : ""} ${num ? "input--num" : ""}`}
      data-saves=""
      value={v}
      {...tip(v, { clipped: true })}
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      onChange={(e) => {
        setV(e.target.value);
        if (validate) check(e.target.value);
      }}
      onBlur={() => void commit()}
      onKeyDown={(e) =>
        e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && e.currentTarget.blur()
      }
    />
  );
}
