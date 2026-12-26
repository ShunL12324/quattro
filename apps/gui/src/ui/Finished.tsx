// What is finished, in a window of its own: the newest first, with a search; some at a time, so hundreds stay fast.
import { type ReactNode, useDeferredValue, useMemo, useRef, useState } from "react";

import { Icon } from "../design";
import { Dialog } from "./Dialog";
import { ShowMore } from "./ShowMore";

const PAGE = 60;

/** `text`: what a thing is found by; `row`: how it stands in the list. */
export function FinishedWindow<T>({
  title,
  find: hint,
  none,
  items,
  text,
  row,
  onClose,
}: {
  title: string;
  find: string;
  none: string;
  items: T[];
  text: (item: T) => string;
  row: (item: T) => ReactNode;
  onClose: () => void;
}) {
  const [find, setFind] = useState("");
  const [shown, setShown] = useState(PAGE);
  // the list keeps the height it had before the search, so the window does not jump with what is found
  const list = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  const words = useDeferredValue(find).trim().toLowerCase();
  const found = useMemo(() => {
    if (!words) return items;
    const parts = words.split(/\s+/);
    return items.filter((item) => {
      const own = text(item).toLowerCase();
      return parts.every((p) => own.includes(p));
    });
  }, [items, text, words]);

  return (
    <Dialog title={title} name="finished" width={680} onClose={onClose}>
      <label className="finished-find">
        <Icon name="search" size={16} />
        <input
          type="text"
          value={find}
          placeholder={hint}
          aria-label={hint}
          onChange={(e) => {
            if (!find) setHeight(list.current?.offsetHeight);
            setFind(e.target.value);
            setShown(PAGE);
          }}
        />
        <small>{found.length}</small>
      </label>
      <div ref={list} className="finished-list" style={{ height }}>
        {found.slice(0, shown).map(row)}
        <ShowMore left={found.length - shown} page={PAGE} onMore={() => setShown(shown + PAGE)} />
        {!found.length && <p className="finished-none">{none}</p>}
      </div>
    </Dialog>
  );
}
