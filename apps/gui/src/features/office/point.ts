import { type PointerEvent } from "react";

/** A figure and its line in the list point at each other. Told to the elements themselves: a pointer passing over
 *  40 lines renders nothing. */
export function point(e: PointerEvent, name: string | null) {
  const team = e.currentTarget.closest(".team-surface");
  for (const row of team?.querySelectorAll<HTMLElement>(".member[data-who]") ?? [])
    row.classList.toggle("pointed", row.dataset.who === name);
  team?.querySelector(".office-figures")?.dispatchEvent(new CustomEvent("point", { detail: name }));
}
