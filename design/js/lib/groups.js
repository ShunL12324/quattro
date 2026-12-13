/* Draw once per group identity. A rename or a change in recency must not change the emblem. */
window.QGroupMarks = (() => {
  // Broad silhouettes and an ink edge, like the small member portraits.
  const shapes = [
    '<path d="M12 10C5 12 1 7 4 4S12 5 12 10ZM14 12C12 5 17 1 20 4S19 12 14 12ZM12 14C19 12 23 17 20 20S12 19 12 14ZM10 12C12 19 7 23 4 20S5 12 10 12Z"/>',
    '<path d="M3 17 8 8Q9 6 10 8L13 13 15 10Q16 8 17 10L21 17Q22 20 19 20H5Q2 20 3 17Z"/><circle cx="15" cy="5" r="2.4"/><path fill="none" d="M13 13 11 16"/>',
    '<path d="M12 4V8"/><circle cx="12" cy="4" r="1.6"/><rect x="3" y="7" width="18" height="13" rx="4"/><path d="M8 12V14M16 12V14M10.5 17H13.5"/>',
    '<path d="M3 15 12 10 21 15V17L12 22 3 17Z"/><path d="M3 11 12 6 21 11V13L12 18 3 13Z"/><path d="m3 7 9-5 9 5v2l-9 5-9-5Z"/>',
    '<path d="M12 7Q8 4 3 5L2.5 18Q8 17 12 20Q16 17 21.5 18L21 5Q16 4 12 7ZM12 7V20"/><path fill="none" d="m6 9 3 1m6 0 3-1"/>',
    '<path d="M11 3 3 14H11ZM14 6V14H21Z"/><path d="M2 16H22L18 21H6Z"/>',
    '<path d="M6 20C0 19 2 10 8 11C7 3 18 2 18 10C24 10 23 20 18 20ZM8 11Q10 11 11 13"/>',
    '<path d="M4 20 8 13C1 4 15 1 21 3C21 13 16 22 8 17Z"/><path d="M7 17 16 8M11 13V9M13 11H17"/>',
    '<path d="m7 5 5-3 5 3 4 6-3 8-6 3-6-3-3-8Z"/><path fill="none" d="m12 5-2 6-4 1 4 1 2 6 2-6 4-1-4-1Z"/>',
    '<path d="M4 10Q12 2 20 10V20H4Z"/><path d="M2 12 12 3 22 12 19 13 12 7 5 13Z"/><path d="M10 20V15H14V20"/>',
    '<path d="m6 4 2 3H19Q21 7 21 10V17Q21 20 18 20H5Q3 20 3 17V7Q3 4 6 4Z"/><path fill="none" d="M7 11 10 13.5 7 16M13 16H17"/>',
    '<path d="M5 20C8 13 2 8 8 5L18 3V16Q18 22 12 20Q8 16 15 14V8L9 9V17Q9 22 5 20Z"/>',
  ];
  const tones = ["#a4bfcb", "#a3bdac", "#b8acd1", "#a1b2cf", "#c4a8b6", "#89bdc1"];
  // Use a numeric group id or a stable host/group key, never a display name.
  function svg(key) {
    let seed = 0;
    if (Number.isSafeInteger(key) && key >= 0) seed = key;
    else for (const ch of String(key)) seed = (Math.imul(seed, 31) + ch.codePointAt(0)) >>> 0;
    const shape = seed % shapes.length;
    const color = tones[(shape + Math.floor(seed / shapes.length)) % tones.length];
    return `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="${color}" stroke="#465059" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round">${shapes[shape]}</svg>`;
  }
  return { svg };
})();
