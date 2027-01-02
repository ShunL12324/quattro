// Browser-side layout assertions (injected into the page as window.__layout). Each returns
// findings: { check, detail, box: {x, y, width, height} } with the box in viewport pixels.
(() => {
  const TOL = 0.5;
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth)
      return false;
    // Closed <details> clips its body via ::details-content (block-size: 0), leaving child rects non-zero.
    const det = el.closest("details:not([open])");
    if (det && !el.closest("summary")) return false;
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const c = getComputedStyle(n);
      if (c.visibility === "hidden" || c.opacity === "0" || c.display === "none") return false;
      if (n.inert || n.closest("[inert]")) return false;
    }
    return true;
  };
  const box = (r, pad = 0) => ({
    x: r.left - pad,
    y: r.top - pad,
    width: r.width + 2 * pad,
    height: r.height + 2 * pad,
  });
  const name = (el) => {
    const cls =
      typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join(".") : "";
    const txt = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 24);
    return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}${txt ? ` "${txt}"` : ""}`;
  };
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
  /** The rect of an element's ink: its text when it has any, else the element (icons, controls). */
  const ink = (el) => {
    if (el instanceof SVGSVGElement) return svgInk(el);
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length || !(el.textContent || "").trim()) return el.getBoundingClientRect();
    const left = Math.min(...rects.map((r) => r.left));
    const right = Math.max(...rects.map((r) => r.right));
    const top = Math.min(...rects.map((r) => r.top));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return new DOMRect(left, top, right - left, bottom - top);
  };
  /** An icon's drawn shapes, without the blank margin inside its viewBox. */
  function svgInk(svg) {
    const shapes = [...svg.querySelectorAll("path, circle, ellipse, rect, line, polyline, polygon")]
      .map((s) => s.getBoundingClientRect())
      .filter((r) => r.width > 0 || r.height > 0);
    if (!shapes.length) return svg.getBoundingClientRect();
    const left = Math.min(...shapes.map((r) => r.left));
    const top = Math.min(...shapes.map((r) => r.top));
    const right = Math.max(...shapes.map((r) => r.right));
    const bottom = Math.max(...shapes.map((r) => r.bottom));
    return new DOMRect(left, top, right - left, bottom - top);
  }
  const clips = (c) => /hidden|clip|auto|scroll/.test(c.overflowX) || /hidden|clip|auto|scroll/.test(c.overflowY);
  const ellipsis = (el, c) =>
    c.textOverflow === "ellipsis" || c.webkitLineClamp !== "none" || el.closest(".clip, [data-layout-clip]");

  /** Text cut off by its own box without an ellipsis, or sticking out of the box that clips it. */
  function overflow(root) {
    const out = [];
    for (const el of root.querySelectorAll("*")) {
      if (!visible(el) || !ownText(el).length) continue;
      const c = getComputedStyle(el);
      if (el.closest("pre, code, textarea, input, [data-layout-ignore]")) continue;
      // words for screen readers only
      if (c.clipPath === "inset(50%)") continue;
      if (
        clips(c) &&
        !ellipsis(el, c) &&
        (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2)
      ) {
        if (!/auto|scroll/.test(c.overflowX + c.overflowY))
          out.push({
            check: "clipped",
            detail: `${name(el)}: content ${el.scrollWidth}×${el.scrollHeight} in ${el.clientWidth}×${el.clientHeight}`,
            box: box(el.getBoundingClientRect(), 4),
          });
        continue;
      }
      // text outside the nearest ancestor that clips or paints a surface
      const t = ink(el);
      if (el.matches("td, th")) {
        const er = el.getBoundingClientRect();
        if (t.right > er.right + 1 || t.left < er.left - 1) {
          if (!ellipsis(el, c))
            out.push({
              check: "overflows",
              detail: `${name(el)} sticks out of its own cell by ${Math.round(Math.max(t.right - er.right, er.left - t.left))} px`,
              box: box(er, 4),
            });
        }
        continue;
      }
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const pc = getComputedStyle(p);
        const scrollsX = /auto|scroll/.test(pc.overflowX) && p.scrollWidth > p.clientWidth + 1;
        const surface =
          p.matches("td, th, .gm-card") ||
          clips(pc) ||
          pc.backgroundColor !== "rgba(0, 0, 0, 0)" ||
          pc.borderTopWidth !== "0px" ||
          pc.boxShadow !== "none";
        if (!surface) continue;
        // (the map of tasks is dragged: a card may lie partly out of sight, its words stay on it)
        if (scrollsX || p.matches(".gm-sheet")) break;
        const pr = p.getBoundingClientRect();
        if (t.right > pr.right + 1 || t.left < pr.left - 1) {
          if (!ellipsis(el, c))
            out.push({
              check: "overflows",
              detail: `${name(el)} sticks out of ${name(p)} by ${Math.round(Math.max(t.right - pr.right, pr.left - t.left))} px`,
              box: box(pr, 4),
            });
        }
        break;
      }
    }
    return out;
  }

  /** In-flow siblings whose boxes overlap (flex and grid rows, lists). */
  function overlap(root) {
    const out = [];
    const seen = new Set();
    for (const parent of [root, ...root.querySelectorAll("*")]) {
      // an icon's own shapes overlap by design
      if (parent instanceof SVGElement) continue;
      // the faces of a few people lie on each other by design
      if (parent.matches(".rp-stack, .faces")) continue;
      const kids = [...parent.children].filter((k) => {
        // the message box floats over the conversation by design
        if (!visible(k) || k.matches(".compose-area")) return false;
        const c = getComputedStyle(k);
        return (
          !/absolute|fixed|sticky/.test(c.position) && c.display !== "contents" && !k.matches("[data-layout-ignore]")
        );
      });
      // Wrapped inline siblings share a bounding box across lines without overlapping on any line:
      // compare actual fragment rects for inline elements.
      const rects = (el) => {
        if (getComputedStyle(el).display === "inline") {
          const rs = [...el.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
          if (rs.length) return rs;
        }
        return [el.getBoundingClientRect()];
      };
      for (let i = 0; i < kids.length; i++)
        for (let j = i + 1; j < kids.length; j++) {
          let hit = null;
          for (const a of rects(kids[i])) {
            for (const b of rects(kids[j])) {
              const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (w > 1 && h > 1) {
                hit = { a, b, w, h };
                break;
              }
            }
            if (hit) break;
          }
          if (hit) {
            const { a, b, w, h } = hit;
            const key = name(kids[i]) + "|" + name(kids[j]);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({
              check: "overlap",
              detail: `${name(kids[i])} and ${name(kids[j])} overlap ${Math.round(w)}×${Math.round(h)} px`,
              box: box(
                new DOMRect(
                  Math.min(a.left, b.left),
                  Math.min(a.top, b.top),
                  Math.max(a.right, b.right) - Math.min(a.left, b.left),
                  Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top),
                ),
                4,
              ),
            });
          }
        }
    }
    return out;
  }

  /** Rows on the height scale. */
  function rowHeights(rows, scale) {
    const out = [];
    for (const el of rows) {
      if (!visible(el)) continue;
      const h = Math.round(el.getBoundingClientRect().height * 2) / 2;
      if (!scale.includes(h))
        out.push({
          check: "row height",
          detail: `${name(el)} is ${h} px (scale ${scale.join("/")})`,
          box: box(el.getBoundingClientRect(), 2),
        });
    }
    return out;
  }

  /** The first icon and the first line of text in a row share a vertical centre. */
  function iconCentre(rows) {
    const out = [];
    for (const row of rows) {
      if (!visible(row)) continue;
      // a corner badge on a portrait (the lead's crown) sits off the line on purpose
      const icon = [...row.querySelectorAll("svg, img")].find(
        (s) => visible(s) && s.getBoundingClientRect().width <= 28 && !s.closest(".crown-mark"),
      );
      if (!icon) continue;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let line = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent.trim() || !visible(n.parentElement)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        line = [...range.getClientRects()].find((r) => r.width > 0);
        if (line) break;
      }
      if (!line) continue;
      const ir = icon.getBoundingClientRect();
      // text centre from the font's line box, not the glyphs
      const diff = ir.top + ir.height / 2 - (line.top + line.height / 2);
      if (Math.abs(diff) > 1)
        out.push({
          check: "icon centre",
          detail: `${name(row)}: icon centre ${diff > 0 ? "below" : "above"} the first line by ${Math.abs(diff).toFixed(1)} px`,
          box: box(row.getBoundingClientRect(), 2),
        });
    }
    return out;
  }

  /** Within each container, the given parts share an edge (their ink, ±0.5 px). parts: selectors. */
  function edges(containers, side, parts, label) {
    const out = [];
    for (const c of containers) {
      if (!visible(c)) continue;
      const found = [];
      // a part written "box:<selector>" is measured by its box instead of its ink
      for (const sel of parts) {
        const byBox = sel.startsWith("box:");
        for (const el of c.querySelectorAll(byBox ? sel.slice(4) : sel))
          if (visible(el)) found.push([sel, el, byBox ? el.getBoundingClientRect() : ink(el)]);
      }
      if (found.length < 2) continue;
      const values = found.map(([, , r]) => (side === "left" ? r.left : r.right));
      const ref = side === "left" ? Math.min(...values) : Math.max(...values);
      const off = found.filter(([, , r]) => Math.abs((side === "left" ? r.left : r.right) - ref) > TOL);
      if (off.length)
        out.push({
          check: `${side} edge`,
          detail: `${label}: ${off.map(([sel, , r]) => `${sel} at ${(side === "left" ? r.left : r.right).toFixed(1)}`).join(", ")} vs ${ref.toFixed(1)} (${found
            .filter((f) => !off.includes(f))
            .map(([s]) => s)
            .join(", ")})`,
          box: box(c.getBoundingClientRect(), 2),
        });
    }
    return out;
  }

  /** Every block of a message starts at the message's text edge, measured on its painted box (a hover
   *  plate, a card, a panel): the by-line, quote, text, attachments, the run line and its unfolded
   *  panel. `blocks`: selectors inside each message's column, besides its direct children. */
  function blockEdges(columns, blocks) {
    const out = [];
    for (const col of columns) {
      if (!visible(col)) continue;
      const ref = col.getBoundingClientRect().left + parseFloat(getComputedStyle(col).paddingLeft || "0");
      const parts = [...col.children, ...blocks.flatMap((sel) => [...col.querySelectorAll(sel)])].filter(visible);
      const off = parts.filter((el) => Math.abs(el.getBoundingClientRect().left - ref) > TOL);
      if (off.length)
        out.push({
          check: "block edge",
          detail: `message blocks off the text edge ${ref.toFixed(1)}: ${off
            .map((el) => `${name(el)} at ${el.getBoundingClientRect().left.toFixed(1)}`)
            .join(", ")}`,
          box: box(col.getBoundingClientRect(), 2),
        });
    }
    return out;
  }

  /** Within each container, the drawn ink of each `parts` icon is centred on `ref` (±1 px), and the
   *  icon actually draws something. */
  function axis(containers, ref, parts, label) {
    const out = [];
    for (const c of containers) {
      if (!visible(c)) continue;
      const r = c.querySelector(ref);
      if (!r || !visible(r)) continue;
      const rb = r.getBoundingClientRect();
      const centre = rb.left + rb.width / 2;
      for (const sel of parts)
        for (const el of c.querySelectorAll(sel)) {
          if (!visible(el)) continue;
          const drawn = el.querySelectorAll("path, circle, rect, polygon, ellipse, line, polyline").length;
          if (!drawn) {
            out.push({
              check: "icon drawn",
              detail: `${label}: ${sel} draws nothing`,
              box: box(el.getBoundingClientRect(), 4),
            });
            continue;
          }
          const i = svgInk(el);
          const at = i.left + i.width / 2;
          if (Math.abs(at - centre) > 1)
            out.push({
              check: "icon axis",
              detail: `${label}: ${sel} centred at ${at.toFixed(1)} vs ${ref} at ${centre.toFixed(1)}`,
              box: box(el.getBoundingClientRect(), 4),
            });
        }
    }
    return out;
  }

  /** All four corners of each element have the same radius. */
  function corners(els, expected) {
    const out = [];
    for (const el of els) {
      if (!visible(el)) continue;
      const c = getComputedStyle(el);
      const radii = [
        c.borderTopLeftRadius,
        c.borderTopRightRadius,
        c.borderBottomRightRadius,
        c.borderBottomLeftRadius,
      ];
      if (new Set(radii).size > 1 || (expected && radii[0] !== expected))
        out.push({
          check: "corners",
          detail: `${name(el)}: ${radii.join(" ")}${expected ? ` (want ${expected})` : ""}`,
          box: box(el.getBoundingClientRect(), 4),
        });
    }
    return out;
  }

  /** Each element (or, for a full-width line, what it holds) is centred in its closest `within`, ±1 px. */
  function centred(els, within) {
    const out = [];
    for (const el of els) {
      const frame = el.closest(within);
      if (!visible(el) || !frame) continue;
      // a full-width line is measured by what it holds; a narrower element by itself
      const own = el.getBoundingClientRect();
      const f = frame.getBoundingClientRect();
      const parts =
        own.width < f.width - 1 ? [own] : [...el.children].filter(visible).map((c) => c.getBoundingClientRect());
      if (!parts.length) continue;
      const left = Math.min(...parts.map((r) => r.left));
      const right = Math.max(...parts.map((r) => r.right));
      const off = (left + right) / 2 - (f.left + f.right) / 2;
      if (Math.abs(off) > 1)
        out.push({
          check: "centred",
          detail: `${name(el)}: ${off.toFixed(1)} px off the centre of ${within}`,
          box: box(el.getBoundingClientRect(), 4),
        });
    }
    return out;
  }

  /** A button's icon and text keep at least `min` px from the left and right edges of its box, so a
   *  fill never starts right at the ink (boss #6485, lib button-padding). Text cut by an ellipsis
   *  counts up to where it is cut. Skipped: inline text links, and icon-only buttons whose icon is
   *  centred (tool squares). A candidate is marked `data-layout-pad`; the scenario then hovers it
   *  and keeps the finding only when the button itself paints a fill (`painted`), since some row
   *  buttons hand their hover fill to a padded parent. */
  let padSeq = 0;
  function padded(els, min = 4) {
    const out = [];
    for (const el of els) {
      if (!visible(el) || getComputedStyle(el).display === "inline") continue;
      const r = el.getBoundingClientRect();
      // the box a part is cut by: its nearest clipping ancestor inside the button, else the button
      const cut = (node) => {
        for (let p = node.parentElement; p && p !== el; p = p.parentElement)
          if (clips(getComputedStyle(p))) return p.getBoundingClientRect();
        return r;
      };
      const clamp = (part, c) => {
        const left = Math.max(part.left, c.left);
        return new DOMRect(left, part.top, Math.max(0, Math.min(part.right, c.right) - left), part.height);
      };
      const icons = [...el.querySelectorAll("svg")].filter(visible).map((svg) => clamp(svgInk(svg), cut(svg)));
      const text = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent.trim() || !visible(n.parentElement)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const c = cut(n);
        text.push(...[...range.getClientRects()].filter((q) => q.width > 0).map((q) => clamp(q, c)));
      }
      const parts = [...icons, ...text].filter((q) => q.width > 0);
      if (!parts.length) continue;
      const left = Math.min(...parts.map((q) => q.left)) - r.left;
      const right = r.right - Math.max(...parts.map((q) => q.right));
      if (!text.length && Math.abs(left - right) <= 1) continue;
      if (Math.min(left, right) < min - TOL) {
        const pad = ++padSeq;
        el.dataset.layoutPad = String(pad);
        out.push({
          check: "button padding",
          detail: `${name(el)}: ink ${left.toFixed(1)} px from the left edge, ${right.toFixed(1)} px from the right (min ${min})`,
          box: box(r, 4),
          pad,
        });
      }
    }
    return out;
  }

  /** Markdown tables: wrapper stays inside its text/document container, rows and cells never
   *  overlap each other, and no text or inline chip/code/link paints outside its own cell box. */
  function tables(els) {
    const out = [];
    for (const root of els) {
      for (const wrap of root.querySelectorAll(".md-table")) {
        if (!visible(wrap)) continue;
        const wr = wrap.getBoundingClientRect();
        const host = wrap.closest(".text, .md, .doc-text, .decision-body");
        if (host) {
          const hr = host.getBoundingClientRect();
          if (wr.right > hr.right + 1 || wr.left < hr.left - 1)
            out.push({
              check: "table bounds",
              detail: `.md-table sticks out of ${name(host)} by ${Math.round(Math.max(wr.right - hr.right, hr.left - wr.left))} px`,
              box: box(wr, 4),
            });
        }
        const stream = wrap.closest(".stream");
        if (stream) {
          const sr = stream.getBoundingClientRect();
          const msg = wrap.closest(".message");
          const mr = msg?.getBoundingClientRect();
          if (mr && (mr.left < sr.left - 1 || mr.right > sr.right + 1))
            out.push({
              check: "table bounds",
              detail: `${name(msg)} with table sticks out of .stream by ${Math.round(Math.max(sr.left - mr.left, mr.right - sr.right))} px`,
              box: box(mr, 4),
            });
        }
        const tbl = wrap.querySelector("table");
        if (!tbl) continue;
        const rows = [...tbl.querySelectorAll("tr")];
        for (let i = 0; i + 1 < rows.length; i++) {
          const a = rows[i].getBoundingClientRect();
          const b = rows[i + 1].getBoundingClientRect();
          if (a.bottom > b.top + 1)
            out.push({
              check: "table overlap",
              detail: `table row ${i} overlaps row ${i + 1} by ${Math.round(a.bottom - b.top)} px`,
              box: box(wr, 4),
            });
        }
        for (const row of rows) {
          const cells = [...row.children];
          for (let i = 0; i + 1 < cells.length; i++) {
            const a = cells[i].getBoundingClientRect();
            const b = cells[i + 1].getBoundingClientRect();
            if (a.right > b.left + 1)
              out.push({
                check: "table overlap",
                detail: `table cell ${name(cells[i])} overlaps ${name(cells[i + 1])} by ${Math.round(a.right - b.left)} px`,
                box: box(wr, 4),
              });
          }
          for (const cell of cells) {
            const cr = cell.getBoundingClientRect();
            if (cr.width < 1 || cr.height < 1) continue;
            const ti = ink(cell);
            if (ti.right > cr.right + 1 || ti.left < cr.left - 1 || ti.bottom > cr.bottom + 1 || ti.top < cr.top - 1)
              out.push({
                check: "table cell overflow",
                detail: `${name(cell)} text ink sticks out of its cell by ${Math.round(Math.max(ti.right - cr.right, cr.left - ti.left, ti.bottom - cr.bottom, cr.top - ti.top))} px`,
                box: box(wr, 4),
              });
            for (const child of cell.querySelectorAll("code, a, strong, button, .mention, .task-ref")) {
              const rects =
                getComputedStyle(child).display === "inline"
                  ? [...child.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5)
                  : [child.getBoundingClientRect()];
              for (const r of rects) {
                if (r.right > cr.right + 1 || r.left < cr.left - 1 || r.bottom > cr.bottom + 1 || r.top < cr.top - 1) {
                  out.push({
                    check: "table cell overflow",
                    detail: `${name(child)} sticks out of ${name(cell)} by ${Math.round(Math.max(r.right - cr.right, cr.left - r.left, r.bottom - cr.bottom, cr.top - r.top))} px`,
                    box: box(wr, 4),
                  });
                  break;
                }
              }
            }
          }
        }
      }
    }
    return out;
  }

  /** Whether an element paints a plate of its own right now: a fill, a border or a shadow. */
  function painted(el) {
    const c = getComputedStyle(el);
    const clear = (v) => v === "transparent" || /[,/]\s*0\)$/.test(v);
    return (
      !clear(c.backgroundColor) || c.boxShadow !== "none" || (c.borderLeftWidth !== "0px" && !clear(c.borderLeftColor))
    );
  }

  const $$ = (sel) => [...document.querySelectorAll(sel)].filter(visible);
  window.__layout = {
    visible,
    ink,
    overflow,
    overlap,
    rowHeights,
    iconCentre,
    edges,
    blockEdges,
    axis,
    corners,
    centred,
    padded,
    painted,
    tables,
    $$,
  };
})();
