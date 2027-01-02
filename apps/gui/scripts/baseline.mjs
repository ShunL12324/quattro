// A baseline of faults that were there when a check came in, shared by check-knip.mjs and check-css.mjs. A new
// fault fails. One that is gone fails too until it leaves the file (`--prune`), so the file can only shrink.

export function diffBaseline(current, baseline) {
  const baseSet = new Set(baseline);
  const curSet = new Set(current);
  return {
    added: current.filter((k) => !baseSet.has(k)),
    stale: baseline.filter((k) => !curSet.has(k)),
  };
}

/** The same for faults that can stand several times in one file: `{ file: { fault: count } }`. `added` and `stale`
 *  hold the difference in the same form. */
export function diffCounts(current, baseline) {
  const added = {};
  const stale = {};
  const put = (into, file, fault, count) => ((into[file] ??= {})[fault] = count);
  for (const file of new Set([...Object.keys(baseline), ...Object.keys(current)])) {
    const now = current[file] ?? {};
    const then = baseline[file] ?? {};
    for (const fault of new Set([...Object.keys(then), ...Object.keys(now)])) {
      const more = (now[fault] ?? 0) - (then[fault] ?? 0);
      if (more > 0) put(added, file, fault, more);
      if (more < 0) put(stale, file, fault, -more);
    }
  }
  return { added, stale };
}

/** The baseline without what is gone: never a fault, or a count, it did not have. */
export function pruneCounts(current, baseline) {
  const left = {};
  for (const [file, faults] of Object.entries(baseline))
    for (const [fault, count] of Object.entries(faults)) {
      const still = Math.min(count, current[file]?.[fault] ?? 0);
      if (still > 0) (left[file] ??= {})[fault] = still;
    }
  return left;
}
