/** The open dialog layers and their close actions, the top one last. */
export const layers: { el: HTMLElement; close: () => void }[] = [];

/** Closes the open dialogs, as when the app goes somewhere else by itself. False, and all stay, when a
 *  text is being written in one. */
export function closeDialogs(): boolean {
  const writing = ({ el }: { el: HTMLElement }) =>
    [...el.querySelectorAll("textarea")].some((field) => field.value.trim());
  if (layers.some(writing)) return false;
  for (const layer of [...layers].reverse()) layer.close();
  return true;
}
