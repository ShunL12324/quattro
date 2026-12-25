// The figures as pictures rendered beforehand (design/people), all on one canvas.
import { EMPTY_DESK, pictureOf } from "../../design/figures";
import { FIGURE, type Layout } from "./floor";
import { type Seated } from "./Room";
import { FRAMES, now, onBeat } from "./strips";

/** Draws the people of a room (the project or thread it belongs to) into `host`, which covers the drawing of the
 *  floor, until what it returns is called. A "point" event on the host names the one pointed at (null: nobody). */
export type Painter = (host: HTMLElement, people: Seated[], layout: Layout, room: number) => () => void;

const images = new Map<string, HTMLImageElement>();
function imageOf(url: string) {
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.src = url;
    images.set(url, img);
  }
  return img;
}

/** Calls `see` when the window comes to a screen of another scale: a size on the page does not change by that. */
export function onScale(see: () => void, signal: AbortSignal) {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    "change",
    () => {
      see();
      onScale(see, signal);
    },
    { once: true, signal },
  );
}

/** How visible the others are while one is pointed at. */
const FAINT = 0.4;

/** Keeps the figures drawn: at each beat while somebody works, and when a picture, the size or the pointer changes. */
export const stills = (
  host: HTMLElement,
  people: Seated[],
  { seats, box: { width } }: Pick<Layout, "box" | "seats">,
): (() => void) => {
  const canvas = host.appendChild(document.createElement("canvas"));
  const pen = canvas.getContext("2d")!;
  const over = new AbortController();
  const pictures = seats.map((_, i) => imageOf(people[i] ? pictureOf(people[i].figure, people[i].doing) : EMPTY_DESK));
  let pointed: string | null = null;
  const paint = (beat: number) => {
    const unit = canvas.width / width;
    const side = FIGURE.size * unit;
    pen.clearRect(0, 0, canvas.width, canvas.height);
    seats.forEach(([x, y], i) => {
      const img = pictures[i];
      if (!img.complete || !img.naturalWidth) return;
      // (each a few pictures ahead of the one before, so nobody types in step)
      const frame = people[i]?.doing === "work" ? (beat + i * 3) % FRAMES : 0;
      const h = img.naturalHeight;
      pen.globalAlpha = pointed !== null && people[i]?.name !== pointed ? FAINT : 1;
      pen.drawImage(img, frame * h, 0, h, h, x * unit, y * unit, side, side);
    });
  };
  const again = () => paint(now());
  for (const img of new Set(pictures)) if (!img.complete) img.addEventListener("load", again, { signal: over.signal });
  host.addEventListener(
    "point",
    (e) => {
      pointed = (e as CustomEvent<string | null>).detail;
      again();
    },
    { signal: over.signal },
  );
  const fit = () => {
    const w = Math.round(canvas.clientWidth * devicePixelRatio);
    const h = Math.round(canvas.clientHeight * devicePixelRatio);
    if (w === canvas.width && h === canvas.height) return;
    canvas.width = w;
    canvas.height = h;
    pen.imageSmoothingQuality = "high";
    again();
  };
  const size = new ResizeObserver(fit);
  size.observe(canvas);
  onScale(fit, over.signal);
  again();
  const stop = people.some((p) => p.doing === "work") ? onBeat(canvas, paint) : undefined;
  return () => {
    over.abort();
    size.disconnect();
    stop?.();
    canvas.remove();
  };
};
