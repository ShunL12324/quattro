// The design system's one name for each thing (#card-2128): the names that are retired with the one that
// took their place, and the corners. Read by the stylelint rules and scripts/check-css.mjs. A retired name
// fails wherever it is used, until tokens.css no longer has it; a new one for a value that has a name fails too.

const named = (use, ...names) => names.map((name) => [name, use]);

/** Retired custom property → what to write for it. */
export const RETIRED = new Map([
  // spacing: u1–u10
  ...named("--u1", "--hair"),
  ...named("--u2", "--xs"),
  ...named("--u3", "--tight"),
  ...named("--u4", "--sm"),
  ...named("--u5, or --panel-inset in the panel", "--row-pad"),
  ...named("--u5", "--md", "--panel-pad"),
  ...named("--u6", "--lg"),
  ...named("--u7", "--xl", "--dialog-pad"),
  ...named("--u8", "--section"),
  ...named("--u9", "--margin"),
  ...named("--u10", "--panel-head"),
  // text: --ink, --muted, --off, and --placeholder in an empty field
  ...named("--ink", "--text-1", "--body-ink"),
  ...named("--muted", "--text-2", "--text-3", "--dim", "--idle"),
  ...named("--off", "--text-4"),
  // corners: see CORNERS
  ...named("--r-inline", "--r1", "--r-tick", "--r-picture", "--r-bar", "--r-avatar-compact"),
  ...named("--r-row", "--r2", "--r-button", "--r-segment", "--r-field", "--r-chip", "--r-choice"),
  ...named("--r-row", "--r-block-small", "--r-code", "--r-bubble-tail"),
  ...named("--r-menu", "--r-search", "--r-track", "--r-notice", "--r-tip"),
  ...named("--r-card, or --r-menu on what floats", "--r3"),
  ...named("--r-card", "--r5", "--r-block", "--r-code-block", "--r-viewer", "--r-composer"),
  ...named("--r-card", "--r-task", "--r-task-live", "--decision-answered-radius"),
  ...named("--r-menu-item", "--r-card-inner"),
  ...named("--r-modal", "--r4", "--r-bubble", "--r-goal", "--decision-radius"),
  ...named("--radius-pill", "--round"),
  // heights: --hit-s, --hit, --row, --row-l, --row-xl
  ...named("--hit", "--regular", "--panel-row", "--rail-row", "--member-active"),
  ...named("--hit-s", "--compact"),
  ...named("--hit, or --row", "--hit-l"),
  ...named("--row", "--row-tall"),
  // motion: --touch, --fade, --step, --shift; --ease, --flow, --exit
  ...named("--touch", "--snap"),
  ...named("--fade", "--short", "--dur-fast"),
  ...named("--step", "--move", "--dur-base"),
  ...named("--shift", "--reveal"),
  ...named("--ease", "--settle", "--ease-enter"),
  ...named("--flow", "--cross"),
  // type
  ...named("--text-meta", "--text-xs"),
  ...named("--text-body", "--text-sm"),
  ...named("--line-meta", "--line-micro"),
  ...named("--line-label", "--line-item"),
  ...named("--meta", "--micro"),
  ...named("--label", "--control"),
  ...named("--weight-regular", "--weight-label"),
  ...named("--meta's 18px line", "--lh-xs"),
]);

/** Every corner there is. A new kind of thing takes one of these. */
export const CORNERS = [
  "--r-inline",
  "--r-row",
  "--r-menu-item",
  "--r-menu",
  "--r-card",
  "--r-modal",
  "--r-avatar",
  "--r-column",
  "--radius-pill",
];
