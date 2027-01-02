// What lies over the window: which of it Esc closes, and what goes when the app goes somewhere else by itself.

/** The place in the window the layers are drawn in (App.tsx puts it over the columns), whatever they were opened
 *  from: the panel hides what is in it while a page lies over it, and folds away in a narrow window. */
export const HOST = ".page-host";

interface Layer {
  el: HTMLElement;
  close: () => void;
}

/** The open layers, the newest last. */
export const layers: Layer[] = [];

/** Puts a layer on top; returns the way to take it off again. */
export function pushLayer(layer: Layer) {
  layers.push(layer);
  return () => void layers.splice(layers.indexOf(layer), 1);
}

/** The top dialog. */
export const topDialog = () => layers[layers.length - 1] as Layer | undefined;

/** Esc, after every nearer handler has seen it: a handler that takes it (a menu, a field, the
 *  reader) calls preventDefault; otherwise the top layer closes. Either way the key ends handled,
 *  because an Esc the page leaves goes back to macOS as cancelOperation:, which leaves the window's
 *  full screen (the image viewer in a full-screen window, #card-623). The native <dialog> cancel is
 *  not used for Esc for the same reason. */
function lastEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.fullscreenElement) return;
  e.preventDefault();
  topDialog()?.close();
}
if (typeof window !== "undefined") {
  // re-added on each Esc so it runs after the window listeners already there
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape") return;
      window.removeEventListener("keydown", lastEscape);
      window.addEventListener("keydown", lastEscape, { once: true });
    },
    true,
  );
}

/** Whether a text is being written in a layer. A setting's field that saves when it is left (ui/Field.tsx)
 *  counts only while it has the focus. */
function writing({ el }: Layer) {
  const at = document.activeElement;
  return [...el.querySelectorAll("textarea")].some((f) => f.value.trim() && (f === at || !("saves" in f.dataset)));
}

/** Closes the open dialogs, as when the app goes somewhere else by itself. False, and all stay,
 *  when a text is being written in one. */
export function closeDialogs(): boolean {
  if (layers.some(writing)) return false;
  for (const layer of [...layers].reverse()) layer.close();
  return true;
}
