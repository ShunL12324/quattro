// The detail pages that are open over the side panel (DetailPage.tsx).
import { reduced } from "../../design/motion";
import { actions, getState } from "../../lib/store";
import { PANEL_LIES_OVER } from "../../ui/useMediaQuery";

interface Page {
  el: HTMLElement;
  close: () => void;
}

/** The open pages, the one that shows last. */
const pages: Page[] = [];

/** Only the newest page shows; the panel under it takes no input (detail.css). */
function arrange() {
  pages.forEach((p, i) => p.el.toggleAttribute("data-under", i < pages.length - 1));
  const app = document.querySelector<HTMLElement>(".desktop");
  if (!app) return;
  const top = pages[pages.length - 1]?.el.dataset.page;
  if (top) app.dataset.page = top;
  else delete app.dataset.page;
}

/** The panel was open and is folded for the pages: it is back when the last one closes. */
let folded = false;

/** Where the panel lies over the conversation it would cover the page that takes its place. */
function foldPanel() {
  if (!getState().panelOpen || !document.querySelector(".desktop.threaded")) return;
  if (!matchMedia(PANEL_LIES_OVER).matches) return;
  folded = true;
  actions.togglePanel();
}

function unfoldPanel() {
  if (folded && !getState().panelOpen) actions.togglePanel();
  folded = false;
}

/** Shows a page over the others; returns the way to take it off, which gives the page under it. */
export function openPage(page: Page) {
  pages.push(page);
  arrange();
  foldPanel();
  return () => {
    pages.splice(pages.indexOf(page), 1);
    arrange();
    if (!pages.length) unfoldPanel();
    return pages[pages.length - 1]?.el;
  };
}

export const closePage = (el: HTMLElement | null) => pages.find((p) => p.el === el)?.close();

/** Closes every open detail page (task, file, diff, document) so the chat underneath is visible. */
export function closePages(): boolean {
  if (!pages.length) return false;
  for (const p of [...pages].reverse()) p.close();
  return true;
}

/** A page this big leaves without its copy: copying it would take longer than the motion. */
const COPY_MAX = 2000;

/** A closing page fades out as a copy over the panel, which is back at once and in use. */
export function leave(el: HTMLElement) {
  if (reduced() || el.hidden || el.hasAttribute("data-under") || el.getElementsByTagName("*").length > COPY_MAX) return;
  const copy = el.cloneNode(true) as HTMLElement;
  copy.classList.add("leaving");
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  for (const node of [copy, ...copy.querySelectorAll("[id]")]) node.removeAttribute("id");
  // a copy has the fields' first text, not what was typed
  const typed = el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  copy.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach((field, i) => {
    if (field.type !== "file") field.value = typed[i].value;
  });
  // a copy never plays sound or loads a file
  for (const media of copy.querySelectorAll<HTMLMediaElement>("video, audio")) media.removeAttribute("src");
  el.after(copy);
  copy.querySelector(".page-body")!.scrollTop = el.querySelector(".page-body")!.scrollTop;
  const done = () => copy.remove();
  copy.addEventListener("animationend", (e) => e.target === copy && done());
  setTimeout(done, 1000);
  // (it may stay: Back in a task being edited only ends the editing)
  requestAnimationFrame(() => el.isConnected && !el.hidden && done());
}
