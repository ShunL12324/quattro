// What stands side by side stands on one line: looked for everywhere on the page, not in places somebody named
// (injected as window.__lines; `pnpm layout` and `pnpm look --lines` run it on every scene). It reads the page as the
// eye does: a container whose parts lie beside each other is a row, one whose parts lie below each other is a stack.
// Each finding: { check, detail, where, off, box }, `where` names the place without its words, so that one fault
// on twenty pages is one fault.
(() => {
  const TOL = 1;
  const SMALL = 40; // an icon, a face, a cross
  const clear = (v) => v === "transparent" || /[,/]\s*0\)$/.test(v);
  const seen = (el) => {
    const r = el.getBoundingClientRect();
    return (
      r.width >= 1 &&
      r.height >= 1 &&
      r.bottom > 0 &&
      r.top < innerHeight &&
      r.right > 0 &&
      r.left < innerWidth &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !el.closest("[inert]")
    );
  };
  const mid = (r) => r.top + r.height / 2;
  const painted = (el) => {
    const c = getComputedStyle(el);
    return (
      !clear(c.backgroundColor) ||
      c.boxShadow !== "none" ||
      (parseFloat(c.borderTopWidth) > 0 && !clear(c.borderTopColor) && parseFloat(c.borderLeftWidth) > 0)
    );
  };
  const words = (n) => (n.textContent || "").trim().replace(/\s+/g, " ").slice(0, 32);
  const path = (el) => {
    const one = (e) => {
      const cls = (e.getAttribute("class") || "").trim().split(/\s+/).filter(Boolean).slice(0, 3).join(".");
      return e.tagName.toLowerCase() + (cls ? "." + cls : "");
    };
    const up = el.parentElement?.closest("[class]");
    return (up && up !== document.body ? one(up) + " > " : "") + one(el);
  };
  const isButton = (el) => el.matches("button, [role=button], .btn, input, select, textarea, [role=switch]");
  // pictures and drawings have their own order inside
  const SKIP =
    "svg, canvas, .av, pre, code, .md, table, [contenteditable], textarea, input, [data-lines-ignore], [data-layout-ignore]";

  /** What is drawn of a sign, without the blank margin around it. */
  function drawn(el) {
    const rects = [...el.querySelectorAll("path, circle, ellipse, rect, line, polyline, polygon")]
      .map((s) => s.getBoundingClientRect())
      .filter((q) => q.width > 0 || q.height > 0);
    return el.matches("svg") && rects.length ? union(rects) : el.getBoundingClientRect();
  }
  /** A box cut to what its clipping parents show of it; null when they hide its middle (a rolling digit). */
  function shown(r, from) {
    let [left, right] = [r.left, r.right];
    for (let p = from, i = 0; p && i < 6; p = p.parentElement, i++) {
      const c = getComputedStyle(p);
      if (c.overflowX === "visible" && c.overflowY === "visible") continue;
      const q = p.getBoundingClientRect();
      if (c.overflowY !== "visible" && (mid(r) < q.top || mid(r) > q.bottom)) return null;
      left = Math.max(left, q.left);
      right = Math.min(right, q.right);
    }
    return right - left > 0.5 ? new DOMRect(left, r.top, right - left, r.height) : null;
  }
  /** The lines of text in a node, each with its box. */
  function linesOf(node) {
    const out = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (
      let n = node.nodeType === 3 ? node : walker.nextNode();
      n;
      n = node.nodeType === 3 ? null : walker.nextNode()
    ) {
      if (!n.data.trim() || !n.parentElement || !seen(n.parentElement)) continue;
      // what opens out of it lies over the page, not in its row
      const over = n.parentElement.closest("[popover]");
      if (over && over !== node && node.contains(over)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const size = parseFloat(getComputedStyle(n.parentElement).fontSize);
      for (const q of range.getClientRects()) {
        const r = q.width > 0.5 && q.height > 0.5 && shown(q, n.parentElement);
        if (r) out.push({ r, size });
      }
    }
    return out;
  }
  const union = (rects) => {
    const l = Math.min(...rects.map((r) => r.left));
    const t = Math.min(...rects.map((r) => r.top));
    return new DOMRect(l, t, Math.max(...rects.map((r) => r.right)) - l, Math.max(...rects.map((r) => r.bottom)) - t);
  };

  /** What a container holds: its elements and its own pieces of text. */
  function partsOf(el) {
    const out = [];
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        if (n.data.trim()) out.push(n);
      } else if (n.nodeType === 1) {
        const c = getComputedStyle(n);
        if (c.display === "contents") out.push(...partsOf(n));
        else if (seen(n) && !/absolute|fixed/.test(c.position)) out.push(n);
      }
    }
    return out;
  }

  /** One part as the eye takes it: a sign, a button, or words, with the heights it may be lined up by. */
  function read(n) {
    if (n.nodeType === 3) {
      const lines = linesOf(n);
      if (!lines.length) return null;
      const box = union(lines.map((l) => l.r));
      return {
        n,
        kind: "text",
        box,
        lines,
        mids: [mid(lines[0].r), mid(lines.at(-1).r), mid(box)],
        at: n.parentElement,
      };
    }
    const box = n.getBoundingClientRect();
    const lines = n.matches("svg, img, .av") ? [] : linesOf(n);
    if (isButton(n)) {
      // words of several lines that can be pressed, without a plate: what stands beside them may go by the first line
      const first = lines.length > 1 && !painted(n) ? [mid(lines[0].r)] : [];
      // a lone sign in a plain button stands where the sign is, not in the middle of what can be pressed
      const sign = !lines.length && !painted(n) && n.querySelector("svg, img, .av");
      return { n, kind: "button", box, lines, mids: [mid(sign ? sign.getBoundingClientRect() : box), ...first], at: n };
    }
    if (!lines.length) {
      const sign = n.matches("svg, img, .av") ? n : n.querySelector("svg, img, .av");
      if (!sign || !seen(sign)) return null;
      const inner = n.querySelectorAll("button, [role=button]");
      if (inner.length === 1 && n !== sign) {
        const b = inner[0].getBoundingClientRect();
        return { n, kind: "button", box: b, lines, mids: [mid(b)], at: inner[0] };
      }
      if (n !== sign && n.querySelectorAll("svg, img, .av").length > 1) {
        // a few signs in a row of their own: the row is looked at by itself
        return box.height <= SMALL ? { n, kind: "signs", box, lines, mids: [mid(box)], at: n } : null;
      }
      const s = sign.getBoundingClientRect();
      if (s.height > SMALL || s.width > SMALL * 1.5) return null;
      return { n, kind: "sign", box: painted(n) ? box : s, lines, mids: [mid(s)], at: n };
    }
    const ink = union(lines.map((l) => l.r));
    const only = n.querySelectorAll("button, [role=button]");
    if (only.length === 1 && only[0].textContent.trim() === n.textContent.trim()) {
      const b = only[0].getBoundingClientRect();
      return { n, kind: "button", box: b, lines, mids: [mid(b)], at: only[0] };
    }
    const mids = [mid(lines[0].r), mid(ink)];
    if (painted(n) || n.querySelector("svg, img, .av")) mids.push(mid(box));
    // a field with its label over it goes by the field
    for (const f of n.querySelectorAll("input, select, textarea, .select-trigger"))
      mids.push(mid(f.getBoundingClientRect()));
    return { n, kind: "text", box, lines, mids, at: n };
  }
  const base = (l) => l.r.bottom - l.r.height * 0.22; // (near enough for two sizes of one font)
  const label = (p) => `${p.kind} ${path(p.at)}${p.lines.length ? ` "${words(p.n)}"` : ""}`;

  const scrollerOf = (el) => {
    let p = el.parentElement;
    while (p && !/auto|scroll/.test(getComputedStyle(p).overflowY)) p = p.parentElement;
    return p;
  };
  /** Does a scrolling parent hide the top or the bottom of it? */
  function cut({ box, at }) {
    for (let p = at.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflowY === "visible") continue;
      const q = p.getBoundingClientRect();
      if (box.top < q.top - 1 || box.bottom > q.bottom + 1) return true;
    }
    return box.top < 0 || box.bottom > innerHeight;
  }

  function rowOf(el, out) {
    const parts = partsOf(el).map(read).filter(Boolean);
    parts.sort((a, b) => a.box.left - b.box.left);
    for (let i = 0; i + 1 < parts.length; i++) {
      const a = parts[i];
      // the nearest one to the right on the same line
      const b = parts.slice(i + 1).find((p) => {
        const across = Math.min(a.box.bottom, p.box.bottom) - Math.max(a.box.top, p.box.top);
        return p.box.left >= a.box.right - 2 && across > 0.3 * Math.min(a.box.height, p.box.height);
      });
      if (!b) continue;
      if (a.kind === "button" && b.kind === "button") {
        const diff = Math.abs(a.box.height - b.box.height);
        // (a whole row that can be pressed is no button beside the one in it)
        if (diff > TOL && painted(a.at) && painted(b.at) && Math.max(a.box.height, b.box.height) <= SMALL)
          out.push({
            check: "button height",
            detail: `${label(a)} is ${a.box.height.toFixed(1)} px, ${label(b)} beside it ${b.box.height.toFixed(1)}`,
            where: `${path(el)}: ${path(a.at)} | ${path(b.at)}`,
            off: diff,
            box: union([a.box, b.box]),
          });
      }
      // half scrolled away: its first line is not the one that is seen
      if (cut(a) || cut(b)) continue;
      // two columns of a page are no row
      if (Math.min(a.box.height, b.box.height) > 120) continue;
      let off = Infinity;
      // what reaches over several rows of a grid stands in the middle of all that is beside it
      if (a.n.nodeType === 1 && /^span [2-9]/.test(getComputedStyle(a.n).gridRowEnd))
        b.mids.push(mid(union(parts.filter((p) => p.box.left >= a.box.right - 2).map((p) => p.box))));
      for (const x of a.mids) for (const y of b.mids) if (Math.abs(x - y) < Math.abs(off)) off = x - y;
      if (a.kind === "text" && b.kind === "text") {
        for (const x of [a.lines[0], a.lines.at(-1)])
          for (const y of [b.lines[0], b.lines.at(-1)])
            for (const d of [base(x) - base(y), x.r.bottom - y.r.bottom, x.r.top - y.r.top])
              if (Math.abs(d) < Math.abs(off)) off = d;
      }
      // (two sizes of text share a baseline, a block of some lines its middle: both are known only to about a pixel)
      const loose = (a.kind === "text" && b.kind === "text") || a.lines.length > 1 || b.lines.length > 1;
      if (Math.abs(off) <= (loose && a.kind !== "sign" && b.kind !== "sign" ? 1.5 : TOL)) continue;
      out.push({
        check: "off the line",
        detail: `${label(a)} stands ${Math.abs(off).toFixed(1)} px ${off > 0 ? "lower" : "higher"} than ${label(b)}`,
        where: `${path(el)}: ${path(a.at)} | ${path(b.at)}`,
        off: Math.abs(off),
        box: union([a.box, b.box]),
      });
    }
  }

  /** Where a part begins for the eye: its plate, or its first word or sign. */
  function starts(n) {
    const p = read(n);
    if (!p) return null;
    const firsts = [];
    if (p.lines.length) firsts.push(Math.min(...p.lines.map((l) => l.r.left)));
    if (n.nodeType === 1) {
      for (const s of n.matches("svg, img, .av") ? [n] : n.querySelectorAll("svg, img, .av")) {
        if (seen(s)) firsts.push(drawn(s).left);
      }
      const signs = [...(n.matches("svg") ? [n] : n.querySelectorAll("svg"))]
        .filter(seen)
        .map((s) => s.getBoundingClientRect().left);
      let plate = null;
      for (let e = n; e; e = e.firstElementChild) {
        if (seen(e) && painted(e)) {
          plate = e.getBoundingClientRect().left;
          break;
        }
      }
      if (!firsts.length) firsts.push(plate ?? p.box.left);
      const left = Math.min(...firsts);
      const also = signs.filter((x) => x < left && left - x < 5); // the sign with the blank margin in it
      // a small sign in the middle of a place made for a face
      const slot = n.querySelector("svg")?.closest(":is(span, div):not(.svgbox)");
      const from = slot && n.contains(slot) && !slot.textContent.trim() ? slot.getBoundingClientRect() : null;
      const inset = from ? from.left + parseFloat(getComputedStyle(slot).paddingLeft) : 0;
      if (from && from.width > 0 && from.width <= SMALL && inset < left && left - inset < 8) also.push(inset);
      if (n.matches("input, textarea")) {
        const c = getComputedStyle(n);
        also.push(p.box.left + parseFloat(c.borderLeftWidth) + parseFloat(c.paddingLeft));
      }
      return { p, left, plate, all: [left, ...also, ...(plate === null ? [] : [plate])] };
    }
    const left = Math.min(...firsts);
    return { p, left, plate: null, all: [left] };
  }

  /** Parts below each other begin at one edge. A step of some size is meant; a few pixels never are. */
  function stackOf(el, out) {
    const parts = partsOf(el).map(starts).filter(Boolean);
    for (let i = 0; i + 1 < parts.length; i++) {
      const [a, b] = [parts[i], parts[i + 1]];
      if (b.p.box.top < a.p.box.bottom - 2) continue;
      const ways = a.all.flatMap((x) => b.all.map((y) => x - y));
      const off = ways.reduce((x, y) => (Math.abs(y) < Math.abs(x) ? y : x));
      const centre = (p) => p.p.box.left + p.p.box.width / 2;
      const mids = (p) => (p.p.lines.length ? union(p.p.lines.map((l) => l.r)) : p.p.box);
      const [ma, mb] = [mids(a), mids(b)];
      if (
        getComputedStyle(b.p.at).justifyContent.endsWith("end") ||
        /end|right/.test(getComputedStyle(b.p.at).textAlign)
      )
        continue;
      if (Math.abs(ma.left + ma.width / 2 - mb.left - mb.width / 2) <= 1 || getComputedStyle(el).textAlign === "center")
        continue;
      if (
        Math.abs(off) <= 1.5 ||
        Math.abs(off) > (b.p.kind === "button" && b.p.lines.length && b.plate === null ? 16 : 6) ||
        Math.abs(centre(a) - centre(b)) < 0.01 * a.p.box.width
      )
        continue;
      out.push({
        check: "left edge",
        detail: `${label(a.p)} begins ${Math.abs(off).toFixed(1)} px ${off > 0 ? "right" : "left"} of ${label(b.p)} below it`,
        where: `${path(el)}: ${path(a.p.at)} / ${path(b.p.at)}`,
        off: Math.abs(off),
        box: union([a.p.box, b.p.box]),
      });
    }
  }

  /** Rows of one kind below each other: a bar or a track begins at one place in all of them. */
  function columnsOf(el, out) {
    const rows = partsOf(el).filter((n) => n.nodeType === 1 && n.classList.length);
    if (rows.length < 3 || rows.some((n) => n.classList[0] !== rows[0].classList[0])) return;
    const byKind = new Map();
    for (const row of rows)
      for (const n of row.children) {
        const q = n.getBoundingClientRect();
        if (!n.classList.length || !seen(n)) continue;
        if ([...row.children].some((o) => o !== n && o.classList[0] === n.classList[0])) continue;
        const bar = painted(n) && !n.textContent.trim() && q.width >= SMALL && q.height <= 24;
        // (words have a column only where the row is a grid)
        if (!bar && !(getComputedStyle(row).display === "grid" && n.textContent.trim())) continue;
        byKind.set(n.classList[0], [...(byKind.get(n.classList[0]) ?? []), q]);
      }
    for (const [kind, all] of byKind) {
      const spread = (v) => Math.max(...v) - Math.min(...v);
      const off = Math.min(spread(all.map((q) => q.left)), spread(all.map((q) => q.right)));
      if (all.length > 2 && off > TOL)
        out.push({
          check: "column",
          detail: `.${kind} stands at different places in ${all.length} rows of ${path(el)}, up to ${off.toFixed(1)} px apart`,
          where: `${path(el)}: .${kind}`,
          off,
          box: union(all),
        });
    }
  }

  /** A dialog: its title, the words below it, and the cross in its corner. */
  function dialogOf(el, out) {
    const r = el.getBoundingClientRect();
    const title = [...el.querySelectorAll("h1, h2, h3, [class*=title]")].find((t) => seen(t) && linesOf(t).length);
    if (!title) return;
    const first = linesOf(title)[0];
    const add = (check, detail, where, off, box) => out.push({ check, detail, where, off, box });
    const titles = [...el.querySelectorAll("h1, h2, h3, [class*=title]")].filter((t) => seen(t) && linesOf(t).length);
    for (const b of el.querySelectorAll("button")) {
      const q = b.getBoundingClientRect();
      // the title nearest to its left
      const title = titles
        .filter(
          (t) =>
            scrollerOf(t) === scrollerOf(b) &&
            linesOf(t)[0].r.right <= q.left &&
            Math.abs(mid(linesOf(t)[0].r) - mid(q)) < 24,
        )
        .at(-1);
      if (!title) continue;
      const first = linesOf(title)[0];
      if (
        !seen(b) ||
        b.contains(title) ||
        title.contains(b) ||
        b.textContent.trim() ||
        q.top > first.r.bottom ||
        q.bottom < first.r.top
      )
        continue;
      const off = mid(q) - mid(first.r);
      // beside a title with words under it, the middle of both is a line too
      const lead = title.parentElement.getBoundingClientRect();
      if (
        Math.abs(off) > TOL &&
        !(lead.height < 80 && lead.height > first.r.height * 1.6 && Math.abs(mid(q) - mid(lead)) <= TOL)
      )
        add(
          "off the line",
          `button ${path(b)} stands ${Math.abs(off).toFixed(1)} px ${off > 0 ? "lower" : "higher"} than the title "${words(title)}"`,
          `dialog ${path(title)} | ${path(b)}`,
          Math.abs(off),
          union([q, first.r]),
        );
    }
    // the next words under the title, when they begin in the same column
    const below = [...el.querySelectorAll("p, label, h3, h4, li, div, span")].find((t) => {
      if (!seen(t) || title.contains(t) || t.contains(title) || t.closest("button, .av, svg, [role=tablist]"))
        return false;
      if (![...t.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) return false;
      const l = linesOf(t)[0];
      return l && l.r.top >= first.r.bottom - 2 && l.r.left < r.left + r.width * 0.4;
    });
    if (!below) return;
    const l = linesOf(below)[0];
    const off = first.r.left - l.r.left;
    // a face before the name is the beginning of both; a field's own column beside a picture is no edge of the title's
    const face = [...el.querySelectorAll(".av")].some(
      (f) =>
        seen(f) &&
        f.getBoundingClientRect().right <= first.r.left + 2 &&
        Math.abs(mid(f.getBoundingClientRect()) - mid(first.r)) < 40,
    );
    if (off > TOL && !face && getComputedStyle(below).textAlign !== "center")
      add(
        "dialog edge",
        `title "${words(title)}" begins ${Math.abs(off).toFixed(1)} px ${off > 0 ? "right" : "left"} of ${path(below)} "${words(below)}" under it`,
        `dialog ${path(title)} / ${path(below)}`,
        Math.abs(off),
        union([first.r, l.r]),
      );
  }

  const isPlate = (el) => {
    const r = el.getBoundingClientRect();
    return r.height <= 120 && r.width > 60 && painted(el);
  };
  /** Words and signs keep off the edge of the plate they stand on, also when only the pointer brings it out. */
  function plateOf(el, out, min = 4) {
    const hover = !isPlate(el);
    const r = el.getBoundingClientRect();
    const inner = linesOf(el).map((l) => l.r);
    for (const s of el.querySelectorAll("svg, img, .av")) if (seen(s)) inner.push(drawn(s));
    // a picture, a face or a lone sign fills its plate or stands in its middle
    if (!inner.length || words(el).length < 2) return;
    const all = union(inner);
    const left = all.left - r.left;
    const right = r.right - all.right;
    const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    if (hover && !radius) return;
    // a small face at the round end of its plate sits closer on purpose
    const face = [...el.querySelectorAll(".av")].some(
      (f) => seen(f) && f.getBoundingClientRect().left - r.left <= left + 1,
    );
    const least = Math.min(face ? left + 2 : left, right);
    if (least >= min - 0.5 || least < -2) return;
    out.push({
      check: "plate edge",
      detail: `${path(el)} "${words(el)}": what stands on ${hover ? "its hover plate" : "the plate"} is ${left.toFixed(1)} px from the left edge, ${right.toFixed(1)} px from the right`,
      where: path(el),
      off: min - least,
      box: r,
      hover: hover ? el : null,
    });
  }
  /** A dot is round, whatever the height of its row. */
  function dotOf(el, out) {
    if (el.childNodes.length || getComputedStyle(el).borderRadius !== "50%" || !painted(el)) return;
    const { offsetWidth: w, offsetHeight: h } = el;
    if (Math.max(w, h) > SMALL || Math.abs(w - h) <= TOL) return;
    out.push({
      check: "round",
      detail: `a dot is ${w} x ${h} px`,
      where: path(el),
      off: Math.abs(w - h),
      box: el.getBoundingClientRect(),
    });
  }

  /** The owner's name in the heading is cut only when its line is full. */
  function ownerOf(el, out) {
    const room = el.closest(".heading-in")?.querySelector(".fill")?.offsetWidth ?? 0;
    if (el.scrollWidth <= el.clientWidth + TOL || room <= SMALL) return;
    out.push({
      check: "cut with room",
      detail: `"${words(el)}" is cut with ${room} px free`,
      where: path(el),
      off: el.scrollWidth - el.clientWidth,
      box: el.getBoundingClientRect(),
    });
  }

  /** The title in the heading gives way last: after the words of the question button, and after the owner. */
  function titleOf(el, out) {
    if (el.scrollWidth <= el.clientWidth + TOL) return;
    const head = el.closest(".heading-in");
    const beside = [...head.querySelectorAll(":scope > .pin > .clip, .heading-owner")].filter(seen);
    if (!beside.length || head.matches(".finding")) return;
    out.push({
      check: "title cut first",
      detail: `"${words(el)}" is cut beside "${beside.map(words).join('", "')}"`,
      where: path(el),
      off: el.scrollWidth - el.clientWidth,
      box: el.getBoundingClientRect(),
    });
  }

  /** A link in a row that is a click area as a whole takes the click itself. */
  function linkOf(el, out) {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!hit || el.contains(hit) || !el.parentElement.parentElement.contains(hit)) return;
    if (hit.closest("[popover]") !== el.closest("[popover]")) return; // an open menu
    out.push({ check: "link covered", detail: `"${words(el)}" lies under ${path(hit)}`, where: path(el), off: 0, box });
  }

  /** The elements that get a fill from a rule with :hover. */
  function hoverPlates() {
    const sel = [];
    const walk = (rules) => {
      for (const rule of rules) {
        if (
          rule.selectorText?.includes(":hover") &&
          rule.style &&
          (rule.style.background || rule.style.backgroundColor)
        )
          for (const one of rule.selectorText.split(/,(?![^(]*\))/)) {
            const at = one.indexOf(":hover");
            if (/[\s>+~]/.test(one.slice(at).replace(/\([^)]*\)/g, ""))) continue; // paints something inside it
            sel.push(one.replaceAll(":hover", ""));
          }
        if (rule.cssRules?.length) walk(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) walk(sheet.cssRules);
    return new Set(
      sel.flatMap((q) => {
        try {
          return [...document.querySelectorAll(q)];
        } catch {
          return [];
        }
      }),
    );
  }

  function check() {
    const out = [];
    // with a dialog open the rest lies behind it, and has scenes of its own
    const open = [...document.querySelectorAll("dialog[open]")].filter(seen);
    const root = open.at(-1) ?? document.body;
    for (const d of open.slice(-1)) dialogOf(d, out);
    const hovers = hoverPlates();
    for (const el of root.querySelectorAll("*")) {
      if (!el.closest("svg, canvas, .av, pre, .md") && seen(el) && (isPlate(el) || hovers.has(el))) plateOf(el, out);
      if (!el.closest("svg, canvas, .av, pre, .md") && seen(el)) dotOf(el, out);
      if (el.matches(".heading-owner") && seen(el)) ownerOf(el, out);
      if (el.matches(".heading-in .conversation-title:is(.clip, :has(.clip))") && seen(el))
        titleOf(el.matches(".clip") ? el : el.querySelector(".clip"), out);
      if (el.matches(".chat-link") && seen(el)) linkOf(el, out);
      if (el.closest(SKIP) || !el.childNodes.length || !seen(el)) continue;
      if (getComputedStyle(el).display === "inline" && !el.querySelector("svg, img, .av")) continue;
      rowOf(el, out);
      stackOf(el, out);
      columnsOf(el, out);
    }
    const known = new Set();
    return out
      .filter((f) => !known.has(f.check + f.where) && known.add(f.check + f.where))
      .map((f, i) => {
        if (f.hover) f.hover.dataset.linesHover = String(i);
        return f.hover ? { ...f, hover: i } : f;
      })
      .map((f) => ({
        ...f,
        box: { x: f.box.left - 24, y: f.box.top - 24, width: f.box.width + 48, height: f.box.height + 48 },
      }));
  }

  /** Every button and sign with its size, to find the odd one among its kind over all pages. */
  function sizes() {
    const out = [];
    const open = [...document.querySelectorAll("dialog[open]")].filter(seen).at(-1) ?? document.body;
    for (const b of open.querySelectorAll("button.btn, .btn, .ib, .tool")) {
      if (!seen(b)) continue;
      const kind = [...b.classList].filter((c) => !/^(on|open|active|busy|primary|danger|quiet|ghost)$/.test(c)).sort();
      out.push({
        kind: "button ." + kind.join("."),
        size: Math.round(b.getBoundingClientRect().height),
        where: path(b),
      });
    }
    for (const s of open.querySelectorAll("svg")) {
      if (!seen(s) || s.closest(".av, canvas")) continue;
      const w = s.getBoundingClientRect().width;
      if (w > SMALL) continue;
      const drawn = [...s.children]
        .map((c) => c.getAttribute("d") ?? c.tagName)
        .join("|")
        .slice(0, 80);
      out.push({ kind: "sign " + drawn, size: Math.round(w * 2) / 2, where: path(s.parentElement) });
    }
    return out;
  }
  let scrollers = null;
  /** Scrolls on to what lies below, in one scrolling part after the other; false when all has been seen. */
  function next() {
    const open = [...document.querySelectorAll("dialog[open]")].filter(seen).at(-1) ?? document.body;
    scrollers ??= [...open.querySelectorAll("*")]
      .filter((el) => {
        // (the chat draws its rows as they come into view, and scenes of its own show them)
        if (el.closest(".stream, textarea, pre, code, .md") || !seen(el)) return false;
        return /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 24;
      })
      .map((el) => ({ el, from: el.scrollTop, steps: 0 }));
    while (scrollers.length) {
      const s = scrollers[0];
      const was = s.el.scrollTop;
      if (s.steps++ < 6) s.el.scrollTop += s.el.clientHeight * 0.8;
      if (s.el.scrollTop > was) return true;
      s.el.scrollTop = s.from;
      scrollers.shift();
    }
    return false;
  }

  window.__lines = { check, sizes, painted, next };
})();
