let watch: IntersectionObserver | undefined;

/** A ref for a mark that turns without end: it is marked `data-away` while out of view, where the
 *  stylesheets hold it still. The browser works out every turning mark again for each frame the page
 *  draws, seen or not (#card-1109). */
export function restAway(el: Element | null) {
  if (!el || typeof IntersectionObserver === "undefined") return;
  watch ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) target.toggleAttribute("data-away", !isIntersecting);
  });
  const io = watch;
  io.observe(el);
  return () => {
    io.unobserve(el);
    el.removeAttribute("data-away");
  };
}
