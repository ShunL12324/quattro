// The guide and standalone view resolve the same canonical scene links.
Q.sceneLink = (key) =>
  "page.html?" +
  new URLSearchParams({
    p: Q.pageName(key),
    theme: Q.prefs.theme,
    locale: Q.prefs.locale,
    motion: Q.root.dataset.motion,
  });
