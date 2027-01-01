// Places that stand off their line and are being repaired: `pnpm layout` names them without failing. Each goes out of
// this list with its repair; the run says when one is no longer found. `place` is a part of the finding's `where`.
export const KNOWN = [
  { place: "div.line.modal-title-lead", why: "#card-1728" },
  { place: "p.confirm-body", why: "#card-1728" },
  { place: "div.task-hold", why: "#card-1728" },
];
