// How long something has lasted, by the minute: "12 min", "5 h", "3 days".
import { useSyncExternalStore } from "react";

import { rough } from "../lib/span";
import { tip } from "./tooltip";

// One timer for all of them. Each draws itself again only when its own words change.
const shown = new Set<() => void>();
let timer = 0;
function everyMinute(tell: () => void) {
  if (!shown.size) timer = window.setInterval(() => shown.forEach((f) => f()), 60_000);
  shown.add(tell);
  return () => {
    shown.delete(tell);
    if (!shown.size) window.clearInterval(timer);
  };
}

/** `from`: seconds before which nothing is shown. `long`: seconds after which the colour changes. `hint`: its tip. */
export function Since({
  at,
  from = 0,
  long = Infinity,
  hint,
}: {
  at: string;
  from?: number;
  long?: number;
  hint?: string;
}) {
  const seconds = () => Math.max(0, (Date.now() - Date.parse(at)) / 1000);
  const text = useSyncExternalStore(everyMinute, () => (seconds() >= from ? rough(seconds()) : ""));
  const late = useSyncExternalStore(everyMinute, () => seconds() >= long);
  return text ? (
    <time className="elapsed" dateTime={at} data-long={late ? "" : undefined} {...(hint ? tip(hint) : {})}>
      {text}
    </time>
  ) : null;
}
