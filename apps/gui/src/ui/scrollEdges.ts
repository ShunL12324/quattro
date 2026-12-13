import { type RefObject, useLayoutEffect } from "react";

/** A dialog's scrolling list fades only on a side with more to see (design/css/pages.css
 *  .sheet-dialog > .stack.more / .scrolled): the classes follow scrolling and any change of size. */
export function useScrollEdges(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      el.classList.toggle("scrolled", el.scrollTop > 1);
      el.classList.toggle("more", el.scrollHeight - el.scrollTop > el.clientHeight + 1);
    };
    const sizes = new ResizeObserver(update);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of el.children) sizes.observe(child);
      update();
    };
    const children = new MutationObserver(watch);
    children.observe(el, { childList: true });
    el.addEventListener("scroll", update, { passive: true });
    watch();
    return () => {
      sizes.disconnect();
      children.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [ref]);
}
