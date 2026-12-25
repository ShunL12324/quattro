// A detail whose content loads (a diff): the item asked for is shown together with its content once
// that has loaded, or after a short wait with its loading state if it is slow. So the dialog does not
// open small and grow when the content lands, and ← → keeps the current item in place until the next
// one is ready instead of collapsing to a loading line between them (#card-632).
import { useCallback, useEffect, useRef, useState } from "react";

/** How long a first open waits for the content before it shows the loading state. */
const OPEN_WAIT = 300;
/** How long a step keeps the current item before the next one's loading state replaces it. */
const STEP_WAIT = 700;

export interface Loaded<T, V> {
  item: T;
  value?: V;
  error?: unknown;
}

/** `kept`: what was open when the list was left, shown again at once. */
export function useLoadedDetail<T, V>(load: (item: T) => Promise<V>, kept?: Loaded<T, V> | null) {
  // what was clicked (a row marks it at once) and what the dialog shows
  const [asked, setAsked] = useState<T | null>(kept?.item ?? null);
  const [shown, setShown] = useState<Loaded<T, V> | null>(kept ?? null);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  const showing = useRef(false);
  useEffect(() => {
    loadRef.current = load;
    showing.current = shown !== null;
  });

  useEffect(() => {
    if (asked === null) return;
    let live = true;
    const slow = window.setTimeout(
      () => live && setShown((s) => (s?.item === asked ? s : { item: asked })),
      showing.current ? STEP_WAIT : OPEN_WAIT,
    );
    const done = (next: Loaded<T, V>) => {
      if (!live) return;
      window.clearTimeout(slow);
      setShown(next);
    };
    loadRef.current(asked).then(
      (value) => done({ item: asked, value }),
      (error: unknown) => done({ item: asked, error }),
    );
    return () => {
      live = false;
      window.clearTimeout(slow);
    };
  }, [asked, tick]);

  const close = useCallback(() => {
    setAsked(null);
    setShown(null);
  }, []);
  /** Loads the shown item again, showing its loading state meanwhile. */
  const retry = useCallback(() => {
    setShown((s) => (s ? { item: s.item } : s));
    setTick((n) => n + 1);
  }, []);
  return { asked, shown, show: setAsked, close, retry };
}
