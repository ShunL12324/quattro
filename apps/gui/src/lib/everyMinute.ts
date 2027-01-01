// One timer for all that says how long ago something was (useSyncExternalStore: each draws itself again only when its
// own words change).
const shown = new Set<() => void>();
let timer = 0;
export function everyMinute(tell: () => void) {
  if (!shown.size) timer = window.setInterval(() => shown.forEach((f) => f()), 60_000);
  shown.add(tell);
  return () => {
    shown.delete(tell);
    if (!shown.size) window.clearInterval(timer);
  };
}
