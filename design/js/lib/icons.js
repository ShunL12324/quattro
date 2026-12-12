// Astra for Quattro. The Q's open shoulder and diagonal baton recur wherever
// a contour meets a handle, a moving hand, or a status mark.
(() => {
  const path = (d, attrs = "") => `<path d="${d}" ${attrs}/>`;
  const ink = 'fill="currentColor" stroke="none"';
  const solid = (d, attrs = "") => path(d, `${ink} ${attrs}`);
  const disc = (x, y, r, cls = "") =>
    `<circle cx="${x}" cy="${y}" r="${r}" class="${cls}" ${ink}/>`;
  const part = (body, cls = "mv") => `<g class="${cls}">${body}</g>`;
  const draw = d => path(d, 'class="draw" pathLength="1"');
  const lines = (...strokes) => strokes.map(d => path(d, 'class="ln" pathLength="1"')).join("");
  const ring = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
  // A spine: a rounded upright with a band near its head.
  const book = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.8"/>` + path(`M${x} ${y + 3.8}H${x + w}`);
  // The two ends of this 315-degree sweep straddle the four o'clock axis.
  const collar = "M15.06 19.39A8 8 0 1 1 19.39 15.06";
  const shell = "M14.8 19.4H9.2C4.9 19.4 3.4 17.6 3.4 13.8V10.2C3.4 6.4 4.9 4.6 9.2 4.6H14.8C19.1 4.6 20.6 6.4 20.6 10.2V13.8C20.6 17.6 19.1 19.4 14.8 19.4Z";
  const shoulder = "M5 19.5C5.7 16.1 8.2 14.5 11.8 14.5S18.4 16.1 19 19.5";
  const head = "M15.45 8.35C15.45 10.85 14.1 12.2 12 12.2S8.55 10.85 8.55 8.35C8.55 6.05 9.9 4.7 12 4.7S15.45 6.05 15.45 8.35Z";
  const glyph = (body, anim) => anim ? { body, anim } : { body };
  const groups = {
    messaging: {
      send: glyph(part(path("M12 19.6V5.4M5.6 11.8 10.9 5.9Q12 4.6 13.1 5.9L18.4 11.8")), "send"),
      at: glyph(draw("M15.2 9.4C14.4 8.7 13.4 8.4 12.4 8.4 9.9 8.4 8.5 10.2 8.5 12.4 8.5 14.5 9.7 15.7 11.4 15.7 13.8 15.7 15.2 13.4 15.2 10.9V9.4L14.9 13.5C14.8 15.1 15.7 15.9 17 15.9 19 15.9 20.4 13.7 20.4 11.4 20.4 6.9 17 3.9 12.5 3.9 7.5 3.9 3.6 7.5 3.6 12.6 3.6 17.5 7.1 20.6 11.9 20.6 13.7 20.6 15 20.3 16.3 19.6"), "at"),
      hash: glyph(["M10.7 4.3 7.6 19.7", "M16.6 4.3 13.5 19.7", "M5.3 9.3H20", "M4 14.8H18.7"].map(d => path(d, 'pathLength="1"')).join(""), "hash"),
      attach: glyph(part(path("M15.5 8.5 9.9 14.1A1.7 1.7 0 0 1 7.5 11.7L13.6 5.6A3.45 3.45 0 1 1 18.5 10.5L11.8 17.2A4.95 4.95 0 1 1 4.8 10.2L10.6 4.4")), "attach"),
      file: glyph(path("M13.2 3.8H9.4Q5.1 3.8 5.1 8.1V15.9Q5.1 20.2 9.4 20.2H14.6Q18.9 20.2 18.9 15.9V9.5L13.2 3.8Z") + path("M12.7 4.2V7.5Q12.7 10 15.2 10L18.4 10", 'class="fold"'), "file"),
      image: glyph(path(shell) + disc(8.4, 9.3, 1.4, "sun") + path("M5.2 17.7 9 13.9Q10.1 12.8 11.2 13.9L12.6 15.3 15.4 12.5Q16.5 11.4 17.6 12.5L20.2 15.1", 'class="hills"'), "image"),
      reply: glyph(part(path("M9.4 6.1 4.8 10.6Q4 11.4 4.8 12.2L9.4 16.7")) + path("M5.8 11.4H11C16.5 11.4 19.5 13.4 20 18.2"), "reply"),
      chat: glyph(path("M8.1 17.7C4.9 16.6 3.2 14.2 3.2 11.1 3.2 6.6 6.6 3.9 12 3.9S20.8 6.6 20.8 11.1C20.8 15.8 17.4 18.3 12.4 18.3L7.5 20.6Z") + draw("M8.6 10.7H15.1"), "chat"),
      quartet: glyph([8, 14.7, 8, 14.7].map((x, i) => disc(x + (i > 1 ? 1.1 : 0), i < 2 ? 8.4 : 15.2, 2.05, `lamp q${i}`)).join(""), "quartet"),
    },
    tasks: {
      tasks: glyph(path("M4.3 7 5.6 8.3 8.2 5.4") + lines("M11.5 7H20", "M11.5 12.6H18.5", "M11.5 18.1H16") + disc(6.1, 12.6, 1.25) + disc(6.1, 18.1, 1.25), "tasks"),
      board: glyph(path(shell) + lines("M7.9 8.7V15.3", "M12 8.7V12.8", "M16.1 8.7V10.5"), "board"),
      stages: glyph(solid("M3 12A1.65 1.65 0 1 1 6.3 12 1.65 1.65 0 1 1 3 12Z") + path("M9.2 12H12.1", 'stroke-width="3.25"') + path("M15.6 12h.25", 'opacity=".4" stroke-width="2.6"') + path("M19.6 12h.25", 'opacity=".4" stroke-width="2.6"'), "stages"),
      "stage-queued": glyph(part(path(collar, 'stroke-dasharray="2.1 4.3"')), "stage-queued"),
      "stage-active": glyph('<circle cx="12" cy="12" r="8" opacity=".3"/>' + path("M12 4A8 8 0 0 1 19.39 15.06", 'class="spin" stroke-width="2.9"'), "stage-active"),
      "stage-review": glyph(path(collar) + disc(12, 12, 2.55, "lamp"), "stage-review"),
      "stage-done": glyph(disc(12,12,9,"stamp") + draw("M7.8 12.1 10.4 14.7Q11 15.3 11.6 14.6L16.7 8.9"), "stage-done"),
      "stage-blocked": glyph(path(collar) + draw("M9.2 14.8 14.8 9.2"), "stage-blocked"),
      lamp: glyph(path("M7.3 16.6A6.6 6.6 0 1 1 16.7 16.6M9.6 19.5Q12 20.3 14.4 19.5") + disc(12, 11.8, 2.65, "lamp"), "lamp"),
      beacon: glyph(disc(12, 12, 1.85, "lamp") + path("M8.2 8.5C6.6 10.6 6.6 13.4 8.2 15.5M15.8 8.5C17.4 10.6 17.4 13.4 15.8 15.5", 'class="b1"') + path("M5.2 5.8A10 10 0 0 0 5.2 18.2M18.8 5.8A10 10 0 0 1 18.8 18.2", 'class="b2"'), "beacon"),
      branch: glyph(path("M7.6 6.4V16.5") + lines("M7.6 15.7C7.6 11.6 16.7 13.4 16.7 7.9") + disc(7.6, 5.9, 2) + ring(7.6, 18.4, 2) + ring(16.7, 5.9, 2), "branch"),
      clock: glyph(path(collar) + part(path("M12 7.3V12")) + path("M12 12 16.1 15.5"), "clock"),
    },
    work: {
      steps: glyph(lines("M4.2 17.8H10.5", "M7.2 12H16.8", "M13.5 6.2H19.8"), "steps"),
      wake: glyph(path(collar) + part(path("M12 7.8V12L9 14")) + lines("M3 5.5 5.6 3.3","M18.4 3.3 21 5.5"), "wake"),
      process: glyph(path(shell) + part(path("M7 12H9L11 8.2 13 15.8 15 12H17")), "process"),
      download: glyph(part(path("M12 3.8V14.4M7.5 10.6 11 14.1Q12 15 13 14.1L16.5 10.6")) + path("M4.5 15.6Q4.5 19.7 8.6 19.7H15.4Q19.5 19.7 19.5 15.6"), "download"),
      tokens: glyph([0, 4.8, 9.6].map(x => part(path(`M${4+x} 14.8L${9+x} 7.8`),"reed")).join(""), "tokens"),
    },
    team: {
      team: glyph(part(`<g transform="translate(-3 0)">${path(head)}</g>`, "hop") + path("M2.8 19.4C3.4 16.2 5.7 14.7 9 14.7S14.5 16.2 15.1 19.4") + part(path("M15.2 5.4C19.4 5.1 20.1 11.8 15.8 12.1M16.8 15.1C19.1 15.7 20.6 17.1 21.1 19.3"), "hop"), "team"),
      baton: glyph(part(path("M4.8 4.8 14.6 14.6") + solid("M13.5 16.9A2.4 2.4 0 0 1 16.9 13.5L19.2 15.8A2.4 2.4 0 0 1 15.8 19.2Z", 'class="lamp"')), "baton"),
      recruit: glyph(`<g transform="translate(-2.6 0)">${path(head)}</g>` + path("M3.5 19.4C4.1 16.2 6.4 14.7 9.5 14.7Q11.3 14.7 12.8 15.3") + part(path("M17.7 13.5V20.1M14.4 16.8H21")), "recruit"),
      person: glyph(part(path(head), "hop") + path(shoulder), "person"),
    },
    actions: {
      search: glyph(path("M13.3 17.1A6.7 6.7 0 1 1 17.1 13.3") + part(path("M14.7 14.7 20 20")), "search"),
      plus: glyph(part(path("M12 5V19")) + path("M5 12H19"), "plus"),
      close: glyph(part(path("M6.6 6.6 17.4 17.4"), "pa") + part(path("M17.4 6.6 6.6 17.4"), "pb"), "close"),
      check: glyph(draw("M4.8 12.1 9.2 16.5Q10 17.3 10.9 16.3L19.2 6.9"), "check"),
      "chevron-down": glyph(part(path("M6.7 9.4 10.7 13.5Q12 14.85 13.3 13.5L17.3 9.4")), "chevron-down"),
      "chevron-right": glyph(part(path("M9.4 6.7 13.5 10.7Q14.85 12 13.5 13.3L9.4 17.3")), "chevron-right"),
      "arrow-right": glyph(part(path("M4.7 12H19"), "shaft") + part(path("M13.3 6.4 18.1 11Q19.2 12 18.1 13L13.3 17.6")), "arrow-right"),
      more: glyph([5.9, 12, 18.1].map(x => disc(x, 12, 1.7, "hop")).join(""), "more"),
      retry: glyph(part(path("M19.4 13.5A7.5 7.5 0 1 1 17.6 7.1L19.2 8.9M19.3 4.4V8Q19.3 9.3 18 9.3H14.4")), "retry"),
      stop: glyph(part(`<rect x="5" y="5" width="14" height="14" rx="3.5"/>`), "stop"),
      pause: glyph(["M8.8 6.4V17.6", "M15.2 6.4V17.6"].map(d => path(d, 'class="hop" stroke-width="3.25"')).join(""), "pause"),
      play: glyph(part(solid("M7.1 7.4C7.1 5.45 8.45 4.95 10 5.85L18.5 10.7Q20.9 12 18.5 13.3L10 18.15C8.45 19.05 7.1 18.55 7.1 16.6Z")), "play"),
      edit: glyph(part(path("M5.1 14.5 14.5 5.1A3.05 3.05 0 0 1 18.9 9.5L9.5 18.9 4.3 19.7ZM12.9 6.8 17.2 11.1")), "edit"),
      copy: glyph(part(path("M8.3 12.5Q8.3 8.3 12.5 8.3H15.8Q20 8.3 20 12.5V15.8Q20 20 15.8 20H12.5Q8.3 20 8.3 15.8Z"), "pa") + part(path("M4.6 14.5Q3.9 13.5 3.9 11.9V8.1Q3.9 4 8 4H11.8Q13.6 4 14.6 4.7"), "pb"), "copy"),
      trash: glyph(part(path("M4.3 7.6H19.7M8.8 7.1Q8.8 4.3 11.3 4.3H12.7Q15.2 4.3 15.2 7.1"), "pa") + path("M6.3 10.6 6.9 16.5Q7.2 20.1 10.5 20.1H13.5Q16.8 20.1 17.1 16.5L17.7 10.6") + path("M12 11.6V16"), "trash"),
      external: glyph(path("M10.3 5.3H9.1Q4.3 5.3 4.3 10.1V15Q4.3 19.8 9.1 19.8H14Q18.8 19.8 18.8 15V13.8") + part(path("M11.1 12.9 19.1 4.9M13.9 4.6H18.3Q19.4 4.6 19.4 5.7V10.1")), "external"),
      filter: glyph(lines("M4.6 8.2H8.2M13.2 8.2H19.4", "M4.6 15.8H12M17 15.8H19.4") + part(ring(10.7, 8.2, 2.2), "pa") + part(ring(14.5, 15.8, 2.2), "pb"), "filter"),
      pin: glyph(part(path("M12.5 4.3 19.7 11.5M13.5 5.5 9.4 8.3Q7 7.8 5.5 9.3L14.7 18.5Q16.2 17 15.7 14.6L18.5 10.5M9.6 14.4 4.5 19.5")), "pin"),
      // One book stands; the other leans on it at the Q's baton angle and straightens up on hover.
      library: glyph(book(5, 4.4, 6, 15.2) + part(`<g transform="rotate(-16 14.4 19.6)">${book(14.4, 6, 5, 13.6)}</g>`), "library"),
      folder: glyph(path("M3.3 9.1Q3.3 5 7.5 5H8.9C11.2 5 11.2 7.7 13.6 7.7H16.5Q20.7 7.7 20.7 11.8", 'class="flap"') + path("M20.7 11.8V14.6Q20.7 19.1 16.2 19.1H7.8Q3.3 19.1 3.3 14.6V9.1"), "folder"),
      terminal: glyph(path(shell) + path("M7.7 9.3 9.9 11.4Q10.6 12 9.9 12.6L7.7 14.7") + solid("M13.3 13.6H16.4A1 1 0 0 1 16.4 15.6H13.3A1 1 0 0 1 13.3 13.6Z", 'class="lamp"'), "terminal"),
    },
    system: {
      dial: glyph(path("M6.4 17.7A8 8 0 1 1 17.6 17.7") + part(path("M12 12 15 8.3")) + disc(12, 12, 1.4), "dial"),
      sidebar: glyph(path(shell) + part(path("M9.6 8.5V15.5", 'stroke-width="2.7"')), "sidebar"),
      panel: glyph(path(shell) + part(path("M14.4 8.5V15.5", 'stroke-width="2.7"')), "panel"),
      bell: glyph(part(path("M5.4 15.5C6.4 14.1 6.45 12.8 6.6 10.8 6.9 7.2 8.8 5 12 5S17.1 7.2 17.4 10.8C17.55 12.8 17.6 14.1 18.6 15.5 19.4 16.6 18.9 17.3 17.4 17.3H6.6C5.1 17.3 4.6 16.6 5.4 15.5Z")) + part(path("M10.2 20Q12 21.5 13.8 20"), "clapper"), "bell"),
      theme: glyph(ring(12, 12, 7.9) + part(solid("M17.59 6.41A7.9 7.9 0 0 1 6.41 17.59Z")), "theme"),
      warning: glyph(path("M9.9 6.1C11 4.2 13 4.2 14.1 6.1L20 16.2C21 18.1 20 19.7 17.8 19.7H6.2C4 19.7 3 18.1 4 16.2Z") + part(path("M12 9.2V12.6")) + disc(12, 16.1, 1.05, "lamp"), "warning"),
      link: glyph(part(path("M9.1 11.1 5.9 14.3A3.1 3.1 0 0 0 10.3 18.7L13.5 15.5"), "pa") + part(path("M14.9 12.9 18.1 9.7A3.1 3.1 0 0 0 13.7 5.3L10.5 8.5"), "pb") + path("M9.4 14.6 14.6 9.4", 'class="mid"'), "link"),
      command: glyph(draw("M9.2 9.2H6.9A2.4 2.4 0 1 1 9.2 6.8V17.2A2.4 2.4 0 1 1 6.8 14.8H17.2A2.4 2.4 0 1 1 14.8 17.2V6.8A2.4 2.4 0 1 1 17.2 9.2Z"), "command"),
    },
  };

  // Snap the control edges to physical CSS pixel centers at every requested
  // size. The non-scaling stroke keeps the native caption hairline at 1px.
  function windowPath(name, size) {
    const snap = n => (Math.round(n * size / 24 - 0.5) + 0.5) * 24 / size;
    const lo = snap(6.75), hi = snap(17.25), mid = snap(12);
    const inset = snap(9.75), end = snap(14.25);
    const attrs = 'vector-effect="non-scaling-stroke"';
    if (name === "win-min") return part(path(`M${lo} ${mid}H${hi}`, attrs));
    if (name === "win-close") return part(path(`M${lo} ${lo}L${hi} ${hi}`, attrs), "pa") + part(path(`M${hi} ${lo}L${lo} ${hi}`, attrs), "pb");
    const rect = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.6" ${attrs}/>`;
    if (name === "win-max") return part(rect(lo, lo, hi - lo, hi - lo));
    return part(rect(lo, inset, end - lo, hi - inset), "pa") + part(path(`M${inset} ${lo}H${hi - 1.6}Q${hi} ${lo} ${hi} ${lo + 1.6}V${end}`, attrs), "pb");
  }
  const captions = ["win-min", "win-max", "win-restore", "win-close"];
  groups.window = Object.fromEntries(captions
    .map(name => [name, { stroke: 1, ...glyph(windowPath(name, 24), name) }]));

  const ICONS = {};
  for (const [group, entries] of Object.entries(groups)) {
    for (const [name, entry] of Object.entries(entries)) ICONS[name] = { ...entry, group };
  }
  function icon(name, { size = 18, cls = "" } = {}) {
    if (!Object.hasOwn(ICONS, name)) return "";
    const entry = ICONS[name];
    const stroke = entry.stroke ?? (size <= 14 ? 2.2 : size <= 16 ? 2 : size <= 20 ? 1.9 : 1.75);
    const body = entry.group === "window" ? windowPath(name, size) : entry.body;
    return `<svg class="i ic ic-${name} ${cls}" data-anim="${entry.anim || ""}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }
  // Design rule: every icon has a motion recipe (it plays when the icon sits in
  // anything interactive). Fail loudly in development if one is missing.
  const still = Object.keys(ICONS).filter((n) => !ICONS[n].anim);
  if (still.length) console.warn("[icons] rule: every icon needs a motion recipe; missing:", still.join(", "));
  window.QIcons = { ICONS, icon };
})();
