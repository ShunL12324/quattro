/** The open dialog layers' close actions, the top one last. */
export const layers: { close: () => void }[] = [];

/** Closes the open dialogs, as when the app goes somewhere else by itself. False, and all stay, when a
 *  text is being written in one. */
export function closeDialogs(): boolean {
  const fields = document.querySelectorAll<HTMLTextAreaElement>("dialog.dialog-layer[open] textarea");
  if ([...fields].some((field) => field.value.trim())) return false;
  for (const layer of [...layers].reverse()) layer.close();
  return true;
}
