// The keyboard focus ring is for navigation. Restoring the insertion point when a
// thread opens should leave the message box as quiet as it was before the switch.
export function installSurfaces() {
  const root = document.documentElement;
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Tab" || event.key === "F6") root.toggleAttribute("data-key-nav", true);
    },
    true,
  );
  document.addEventListener("pointerdown", () => root.removeAttribute("data-key-nav"), true);

  // WebKit accepts the syntax but drops the entire filter chain, including blur.
  // Never hand it the SVG. Build the map once, only if a Windows preview uses it.
  if (!navigator.userAgent.includes("Windows")) return;
  const watch = new MutationObserver(install);
  function install() {
    if (root.dataset.depth !== "glass") return;
    watch.disconnect();
    const map = rimMap();
    if (!map) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("id", "quattro-filters");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.innerHTML = `<defs><filter id="q-rim" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
      <feImage href="${map}" preserveAspectRatio="none" x="0" y="0" width="100%" height="100%" result="edge"/>
      <feDisplacementMap in="SourceGraphic" in2="edge" xChannelSelector="R" yChannelSelector="G" scale="8"/>
    </filter></defs>`;
    document.body.append(svg);
    root.dataset.rim = "on";
  }
  watch.observe(root, { attributes: true, attributeFilter: ["data-depth"] });
  install();
}

// The centre is neutral grey. The outer few pixels sample inward by at most
// four pixels, so only the backdrop at a curved edge bends. Text stays sharp.
function rimMap() {
  const canvas = document.createElement("canvas");
  const w = (canvas.width = 160);
  const h = (canvas.height = 48);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const map = ctx.createImageData(w, h);
  const channel = (p: number, size: number) => {
    const d = Math.min(p, size - 1 - p);
    return 128 + (p < size / 2 ? 127 : -127) * Math.max(0, 1 - d / 4) ** 2;
  };
  for (let i = 0; i < w * h; i++) {
    map.data[4 * i] = channel(i % w, w);
    map.data[4 * i + 1] = channel(Math.floor(i / w), h);
    map.data[4 * i + 2] = 128;
    map.data[4 * i + 3] = 255;
  }
  ctx.putImageData(map, 0, 0);
  return canvas.toDataURL();
}
