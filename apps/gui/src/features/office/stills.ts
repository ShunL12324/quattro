// A figure as pictures rendered beforehand (design/people), drawn on a canvas.
import { type Doing, pictureOf } from "../../design/figures";
import { FRAMES, now, onBeat } from "./strips";

/** Calls `see` when the window comes to a screen of another scale: a size on the page does not change by that. */
function onScale(see: () => void, signal: AbortSignal) {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    "change",
    () => {
      see();
      onScale(see, signal);
    },
    { once: true, signal },
  );
}

/** Keeps the figure drawn in `host` until what it returns is called: at each beat while it works, and when its picture
 *  comes or the size changes. */
export function still(host: HTMLElement, figure: string, doing: Doing): () => void {
  const canvas = host.appendChild(document.createElement("canvas"));
  const pen = canvas.getContext("2d")!;
  const over = new AbortController();
  const img = new Image();
  img.src = pictureOf(figure, doing);
  const paint = (beat: number) => {
    if (!img.complete || !img.naturalWidth) return;
    const h = img.naturalHeight;
    pen.clearRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(img, doing === "work" ? (beat % FRAMES) * h : 0, 0, h, h, 0, 0, canvas.width, canvas.height);
  };
  const again = () => paint(now());
  if (!img.complete) img.addEventListener("load", again, { signal: over.signal });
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
  const stop = doing === "work" ? onBeat(canvas, paint) : undefined;
  return () => {
    over.abort();
    size.disconnect();
    stop?.();
    canvas.remove();
  };
}
