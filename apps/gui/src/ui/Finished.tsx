// What is finished: the newest first, with a search; some at a time, so hundreds stay fast. It stands in its list, or in a
// window of its own.
import { type ReactNode, useDeferredValue, useMemo, useRef, useState } from "react";

import { Icon } from "../design";
import { Dialog } from "./Dialog";
import { ShowMore } from "./ShowMore";

const PAGE = 60;
/** So few are seen at a glance. */
const FEW = 8;

interface FinishedListProps<T> {
  /** The placeholder of the search. */
  find: string;
  none: string;
  items: T[];
  /** What a thing is found by. */
  text: (item: T) => string;
  /** How it stands in the list. */
  row: (item: T) => ReactNode;
  /** It is there whatever is searched for, and however far down it stands. */
  pinned?: T;
}

export function FinishedList<T>({ find: hint, none, items, text, row, pinned }: FinishedListProps<T>) {
  const [find, setFind] = useState("");
  const [asked, setAsked] = useState(PAGE);
  // the list keeps the height it had before the search, so nothing jumps with what is found
  const list = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  const words = useDeferredValue(find).trim().toLowerCase();
  const found = useMemo(() => {
    if (!words) return items;
    const parts = words.split(/\s+/);
    return items.filter((item) => {
      if (item === pinned) return true;
      const own = text(item).toLowerCase();
      return parts.every((p) => own.includes(p));
    });
  }, [items, text, words, pinned]);
  const shown = Math.max(asked, pinned === undefined ? 0 : found.indexOf(pinned) + 1);

  return (
    <>
      {items.length > FEW && (
        <label className="finished-find">
          <Icon name="search" size={16} />
          <input
            type="text"
            value={find}
            placeholder={hint}
            aria-label={hint}
            onChange={(e) => {
              if (!find) setHeight(list.current?.offsetHeight);
              if (!e.target.value) setHeight(undefined);
              setFind(e.target.value);
              setAsked(PAGE);
            }}
          />
          <small>{found.length}</small>
        </label>
      )}
      <div ref={list} className="finished-list" style={{ minHeight: height }}>
        {found.slice(0, shown).map(row)}
        <ShowMore left={found.length - shown} page={PAGE} onMore={() => setAsked(shown + PAGE)} />
        {!found.length && <p className="finished-none">{none}</p>}
      </div>
    </>
  );
}

export function FinishedWindow<T>({
  title,
  onClose,
  ...list
}: FinishedListProps<T> & { title: string; onClose: () => void }) {
  return (
    <Dialog title={title} name="finished" width={680} onClose={onClose}>
      <FinishedList {...list} />
    </Dialog>
  );
}
