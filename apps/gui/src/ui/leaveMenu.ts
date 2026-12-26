import { reduced } from "../design/motion";

/** A closing list goes back to its trigger as a copy left where it was (overlays.css .leaving), while the
 *  list itself goes at once; inside a modal the copy stays in that modal's layer. */
export function leaveMenu(pop: HTMLElement) {
  if (reduced() || !pop.isConnected) return;
  const box = pop.getBoundingClientRect();
  if (!box.width) return;
  const copy = pop.cloneNode(true) as HTMLElement;
  for (const attr of ["popover", "id", "role", "aria-label"]) copy.removeAttribute(attr);
  for (const node of copy.querySelectorAll("[id]")) node.removeAttribute("id");
  copy.setAttribute("aria-hidden", "true");
  copy.classList.add("leaving");
  copy.style.setProperty("--leave-opacity", getComputedStyle(pop).opacity);
  copy.style.left = `${box.left}px`;
  copy.style.top = `${box.top}px`;
  copy.style.width = `${box.width}px`;
  copy.style.height = `${box.height}px`;
  (pop.closest("dialog[open]") ?? document.body).append(copy);
  // a clone starts at the top of what was scrolled
  const now = [pop, ...pop.querySelectorAll("*")];
  [copy, ...copy.querySelectorAll("*")].forEach((node, i) => {
    if (now[i]?.scrollTop) node.scrollTop = now[i].scrollTop;
  });
  const done = () => copy.remove();
  copy.addEventListener("animationend", done, { once: true });
  setTimeout(done, 1000);
}

/** The `ref` of a list that React takes out of the page as it closes: `<div ref={leavesAsCopy}>`.
 *  (A ref is let go while its element is still in the page; an effect's cleanup may come after.) */
export const leavesAsCopy = (el: HTMLElement | null) => () => {
  if (el) leaveMenu(el);
};
