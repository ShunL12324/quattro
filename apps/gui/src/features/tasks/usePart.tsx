// The first part of a list that can be very long: a row costs the same whether it is in view or not, so
// only some are drawn, and a click shows more.
import { type ReactNode, useState } from "react";

import { ShowMore } from "../../ui/ShowMore";

/** The first `page` items of `list` (as far as `at`, where that is further), and the button that shows as many again (nothing when all are there). */
export function usePart<T>(list: T[], page: number, at = -1): [T[], ReactNode] {
  const [asked, setAsked] = useState(page);
  const shown = Math.max(asked, at + 1);
  return [
    list.length > shown ? list.slice(0, shown) : list,
    <ShowMore key="more" left={list.length - shown} page={page} onMore={() => setAsked(shown + page)} />,
  ];
}
