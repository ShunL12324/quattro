import { useEffect, useState } from "react";

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  const [asked, setAsked] = useState(query);
  // another query than at the last render: its answer now, not at its next change
  if (asked !== query) {
    setAsked(query);
    setMatches(window.matchMedia(query).matches);
  }
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** No room for the side panel beside the conversation, in a window with threads: it lies over it (app/threads.css). */
export const PANEL_LIES_OVER = "(max-width: 1180px)";

/** No room for the column of threads beside the conversation: the conversation's title opens the list. */
export const NO_THREAD_COLUMN = "(max-width: 840px)";
