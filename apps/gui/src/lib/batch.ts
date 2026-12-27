// Live events of members at work come many a second (each step is a member event and a run event, each
// sentence said meanwhile an aside), and each one draws the lists again. They are put together: at most
// one round every EVERY ms, with only the newest of each. What changes in a round also fades in together:
// alone, each short fade makes the browser draw about ten more frames of the page (#card-1109).
// Everything else is applied as it comes, after what waited before it.
import type { DaemonEvent } from "./api";

const EVERY = 400;

/** What an event replaces when a newer one follows; null: it is applied on its own, at once. */
function replaces(e: DaemonEvent): string | null {
  if (e.kind === "member") return `member ${e.group_id} ${e.member.id}`;
  if (e.kind === "run") return e.run.ended_at ? null : `run ${e.group_id} ${e.run.id}`;
  if (e.kind === "aside") return `aside ${e.group_id} ${e.message.id}`;
  if (e.kind === "remote_event") {
    const inner = replaces(e.event);
    return inner && `${e.host} ${inner}`;
  }
  return null;
}

export function batched(apply: (events: DaemonEvent[]) => void): (e: DaemonEvent) => void {
  const waiting = new Map<string, DaemonEvent>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    const events = [...waiting.values()];
    waiting.clear();
    if (events.length) apply(events);
  };
  const round = () => {
    timer = waiting.size ? setTimeout(round, EVERY) : undefined;
    flush();
  };
  return (e) => {
    const key = replaces(e);
    if (key === null) {
      flush();
      apply([e]);
    } else if (timer === undefined) {
      apply([e]);
      timer = setTimeout(round, EVERY);
    } else waiting.set(key, e);
  };
}
