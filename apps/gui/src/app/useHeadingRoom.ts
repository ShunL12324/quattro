import { type RefObject, useLayoutEffect } from "react";

/** Less of the owner's name than this says nothing. */
const OWNER_MIN = 48;

const isCut = (el: Element | null) => !!el && el.scrollWidth > el.clientWidth;

/**
 * What gives way in a heading with little room: first the words of the question button (`data-tight="words"`), then the
 * owner (cut, then gone: `data-tight="owner"`), the title last. It goes by what fits, not by a width: titles and names
 * differ in length.
 */
export function useHeadingRoom(heading: RefObject<HTMLElement | null>, group: number | undefined) {
  useLayoutEffect(() => {
    const el = heading.current;
    if (!el) return;
    const measure = () => {
      el.removeAttribute("data-tight");
      const owner = el.querySelector(".heading-owner");
      const title = el.querySelector(".conversation-title.clip, .conversation-title .clip");
      if (!isCut(owner) && !isCut(title)) return;
      el.setAttribute("data-tight", "words");
      if (owner && isCut(owner) && owner.clientWidth < OWNER_MIN) el.setAttribute("data-tight", "owner");
    };
    measure();
    // (the free space between them tells when something beside the title comes, goes or changes)
    const watch = new ResizeObserver(measure);
    for (const one of [el, ...el.querySelectorAll(":scope > :is(.heading-words, .fill)")]) watch.observe(one);
    return () => watch.disconnect();
  }, [heading, group]);
}
