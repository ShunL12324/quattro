// Formatting engine launch arguments to match `crates/quattro/src/engine/launch.rs::split_args`.

/** Formats one argument so `engine/launch.rs::split_args` reads it back unchanged (backslashes are
 *  literal there, single and double quotes keep blanks and each other, and adjacent segments join). */
export function shellWord(w: string): string {
  if (w === "") return "''";
  if (!/[\s'"]/.test(w)) return w;
  if (!w.includes("'")) return `'${w}'`;
  if (!w.includes('"')) return `"${w}"`;
  return w.replace(/[^']+|'+/g, (part) => (part[0] === "'" ? `"${part}"` : `'${part}'`));
}
