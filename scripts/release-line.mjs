// What a release must be. The boss's app (0.1.x) reads GitHub's "latest" release to update itself, so
// only the `stable` branch may publish one; `master` is the next version (Quattro Next) and never does.
export const LINE = { branch: "stable", version: /^0\.1\.\d+$/ };

/** Why this may not be released, or null. `behind`: commits of origin/stable not in it. */
export function refusal({ branch, version, behind = 0 }) {
  if (branch !== LINE.branch)
    return `releases come from \`${LINE.branch}\`, this is \`${branch}\`: the boss's app would update itself to it`;
  if (!LINE.version.test(version)) return `the stable line releases 0.1.x, not ${version}`;
  if (behind > 0) return `origin/${LINE.branch} has ${behind} commit(s) not here: pull first`;
  return null;
}
