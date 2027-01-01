// Places that stand off their line and are being repaired: `pnpm layout` names them without failing. Each goes out of
// this list with its repair; the run says when one is no longer found. `place` is a part of the finding's `where`.
export const KNOWN = [
  { place: "details.launch-searched", why: "#card-1744" },
  { place: "div.runlog-body > summary", why: "#card-1744" },
  { place: "span.moved > button", why: "#card-1744" },
  { place: "div.palette-search", why: "#card-1745" },
  { place: "div.own-row > span.av", why: "#card-1745" },
  { place: "div.boot-reason", why: "#card-1745" },
  { place: "nav.path-line > button.crumb", why: "#card-1745" },
  { place: "div.launch-env > button.btn.mini.ghost", why: "#card-1733" },
  { place: "section.panel-card.stack.runs > button", why: "#card-1733" },
  { place: "div.stats-more", why: "#card-1733" },
  { place: ".stats-bar-track", why: "#card-1733" },
  { place: "button.profile-setup-head", why: "#card-1732" },
  { place: "div.profile-intro", why: "#card-1737" },
  { place: "div.profile-name-row", why: "#card-1737" },
  { place: "div.line.modal-title-lead", why: "#card-1728" },
  { place: "p.confirm-body", why: "#card-1728" },
  { place: "div.task-hold", why: "#card-1728" },
];
