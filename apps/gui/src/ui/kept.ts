// What is written in a form and not saved yet, kept for as long as the app runs: whoever closes the form or goes
// elsewhere finds it there again. Only saving and Cancel let go of it.
import { useState } from "react";

const kept = new Map<string, unknown>();

/** State that outlives its component: `set(value, true)` keeps the value under the key for the next time,
 *  `set(value, false)` lets go of what was kept. */
export function useKept<T>(key: string, start: T): [T, (value: T, keep: boolean) => void] {
  const [value, setValue] = useState(() => (kept.has(key) ? (kept.get(key) as T) : start));
  const set = (next: T, keep: boolean) => {
    if (keep) kept.set(key, next);
    else kept.delete(key);
    setValue(next);
  };
  return [value, set];
}
