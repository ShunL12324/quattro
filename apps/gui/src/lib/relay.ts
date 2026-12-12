// Groups as messages between them name them: a computer's address slug, and the group this app
// shows for a name on a computer.
import type { State } from "./store";

/** `Shun’s MacBook Pro` → `shuns-macbook-pro`: how a computer is written in an address (the
 *  daemon's remote::relay::slug). */
export function slug(s: string): string {
  let out = "";
  for (const c of s.replace(/['’]/g, "")) {
    if (/[\p{L}\p{N}]/u.test(c)) out += c.toLowerCase();
    else if (!out.endsWith("-")) out += "-";
  }
  return out.replace(/^-+|-+$/g, "");
}

/**
 * The group this app shows for a group named `name` on `computer` (a name or an address slug; null:
 * the computer `from` lives on, since the daemon names computers relative to that group's own).
 */
export function findGroup(s: State, fromGroup: number, name: string, computer: string | null) {
  const own = s.groups.find((g) => g.id === fromGroup)?.host;
  let host: number | undefined | null;
  if (computer === null) host = own;
  else {
    const want = slug(computer);
    // this computer itself (seen from a paired computer's group), or one of the computers it uses
    if (s.remoteHost && slug(s.remoteHost.name) === want) host = undefined;
    else host = s.hosts.find((h) => slug(h.name) === want)?.id ?? null;
  }
  if (host === null) return undefined;
  return s.groups.find((g) => g.host === host && g.name === name);
}
