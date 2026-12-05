// Moves the caret to the conversation's composer (unless a dialog is open).
export function focusComposer() {
  if (document.querySelector("dialog[open]")) return;
  document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus({ preventScroll: true });
}
