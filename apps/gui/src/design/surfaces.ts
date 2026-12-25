// The keyboard focus ring is for navigation. Restoring the insertion point when a
// thread opens should leave the message box as quiet as it was before the switch.
export function installSurfaces() {
  const root = document.documentElement;
  root.dataset.depth ??= "glass"; // (a preview may have chosen another)
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Tab" || event.key === "F6") root.toggleAttribute("data-key-nav", true);
    },
    true,
  );
  document.addEventListener("pointerdown", () => root.removeAttribute("data-key-nav"), true);

  // WebKit accepts the syntax but drops the entire filter chain, including blur.
  // Never hand it the SVG. Build the maps once, only if Windows shows glass.
  if (!navigator.userAgent.includes("Windows")) return;
  const watch = new MutationObserver(install);
  function install() {
    if (root.dataset.depth !== "glass") return;
    watch.disconnect();
    const filters = Object.entries(PIECES).map(([kind, size]) => {
      const map = rimMap(...size);
      return `<filter id="q-rim-${kind}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
        <feImage href="${map}" preserveAspectRatio="none" x="0" y="0" width="100%" height="100%" result="edge"/>
        <feDisplacementMap in="SourceGraphic" in2="edge" xChannelSelector="R" yChannelSelector="G" scale="8"/>
      </filter>`;
    });
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("id", "quattro-filters");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.innerHTML = `<defs>${filters.join("")}</defs>`;
    document.body.append(svg);
    root.dataset.rim = "on";
  }
  watch.observe(root, { attributes: true, attributeFilter: ["data-depth"] });
  install();
}

/** The usual size of each kind of glass piece, in px. Its map is stretched over it, so with one map per kind
 *  the bent edge is about as wide at the sides as at the top. */
const PIECES = {
  head: [720, 56],
  composer: [716, 110],
  menu: [232, 220],
  pill: [150, 32],
  tab: [72, 32],
} satisfies Record<string, [number, number]>;

/** How far in from the edge the backdrop bends, in px. */
const RIM = 8;

// The centre is neutral grey. The rim samples inward by at most four pixels, so only the backdrop at a
// curved edge bends. Text stays sharp. Half the piece's size is enough, and small maps cost no more than blur.
function rimMap(width: number, height: number) {
  const canvas = document.createElement("canvas");
  const w = (canvas.width = width / 2);
  const h = (canvas.height = height / 2);
  const ctx = canvas.getContext("2d")!;
  const map = ctx.createImageData(w, h);
  const channel = (p: number, size: number) => {
    const d = Math.min(p, size - 1 - p);
    return 128 + (p < size / 2 ? 127 : -127) * Math.max(0, 1 - d / (RIM / 2)) ** 2;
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
