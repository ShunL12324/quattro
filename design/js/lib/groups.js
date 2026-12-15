/* Group marks: the 「银雕」 emblems (vega, design-next/art.js at 61b3a6b), solid silhouettes in the
   row's own colour. Drawn once per group identity: a rename or a change in recency must not
   change the mark. */
window.QGroupMarks = (() => {
  const marks = [
    "M1 20 11 3h5L6 20Zm7 0L18 3h5L13 20Zm7 0 6-10v10Z",
    "M12 2a10 10 0 1 0 .01 0ZM6 16 16 6a6 6 0 0 1-10 10Z",
    "M2 3h5l5 9 5-9h5v18h-5V11l-5 9-5-9v10H2Z",
    "M2 12 12 2l10 10-10 10Zm5 0 5 5 5-5-5-5Zm3 0 2-2 2 2-2 2Z",
    "M2 4 20 2l-2 6L4 9Zm0 8 20-2-2 6-9 1-3 5H3Z",
    "M3 3h8v8H3zm10 0h8v8h-8zM3 13h8v8H3zm10 0h8v8h-8z",
  ];
  // Each silhouette's box, so the six read at the same optical size.
  const bounds = ["-1.5 -2 27 27", "-.5 -.5 25 25", "-.5 -.5 25 25", "-.5 -.5 25 25", "-.5 -.5 25 25", ".75 .75 22.5 22.5"];
  // Use a numeric group id or a stable host/group key, never a display name.
  function svg(key) {
    let seed = 0;
    if (Number.isSafeInteger(key) && key >= 0) seed = key;
    else for (const ch of String(key)) seed = (Math.imul(seed, 31) + ch.codePointAt(0)) >>> 0;
    const mark = seed % marks.length;
    return `<svg viewBox="${bounds[mark]}" width="20" height="20" aria-hidden="true"><path d="${marks[mark]}" fill="currentColor" fill-rule="evenodd"/></svg>`;
  }
  return { svg };
})();
