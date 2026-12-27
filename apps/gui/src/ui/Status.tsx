// A member's working / waiting mark (design/js/kit.js statusMark()).
import { Icon } from "../design";

/** A member's state as a 16 px mark (design/js/kit.js statusMark()): the turning activity arc while it
 *  works, a clock while it waits. The same mark heads the counts and each row's time. */
export function StatusMark({ state }: { state: "working" | "waiting" }) {
  return (
    <span data-state={state} aria-hidden="true">
      <Icon name={state === "working" ? "stage-active" : "clock"} size={16} />
    </span>
  );
}
