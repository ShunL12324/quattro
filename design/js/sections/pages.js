// The guide and standalone view resolve the same canonical scene links.
Q.sceneLink = (key) =>
  "page.html?" +
  new URLSearchParams({
    p: Q.pageName(key),
    theme: Q.root.dataset.theme,
    motion: Q.root.dataset.motion,
  });
