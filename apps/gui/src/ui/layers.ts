// What lies over the window or the panel, and which of it Esc closes.

/** The open layers' close actions (dialogs, and the panel's pages), the top one last. */
const layers: { close: () => void }[] = [];

/** Puts a layer on top, so that Esc closes it first; returns the way to take it off again. */
export function pushLayer(entry: { close: () => void }) {
  layers.push(entry);
  return () => void layers.splice(layers.indexOf(entry), 1);
}

/** Esc, after every nearer handler has seen it: a handler that takes it (a menu, a field, the
 *  reader) calls preventDefault; otherwise the top dialog closes. Either way the key ends handled,
 *  because an Esc the page leaves goes back to macOS as cancelOperation:, which leaves the window's
 *  full screen (the image viewer in a full-screen window, #card-623). The native <dialog> cancel is
 *  not used for Esc for the same reason. */
function lastEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.fullscreenElement) return;
  e.preventDefault();
  layers[layers.length - 1]?.close();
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
