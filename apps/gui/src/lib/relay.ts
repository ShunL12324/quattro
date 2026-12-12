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
    const paired = s.hosts.find((h) => slug(h.name) === want)?.id;
    // a group here never names this computer (that is null); a paired computer's group may: then
    // this one is meant before another paired computer of the same name
    const self = own !== undefined && !!s.remoteHost && slug(s.remoteHost.name) === want;
    host = self ? undefined : (paired ?? null);
  }
  if (host === null) return undefined;
  return s.groups.find((g) => g.host === host && g.name === name);
}
