// The small signs over people who are in a call: everybody of one call has the same colour and shape, so it is seen
// who talks to whom from one end of the room to the other.
import { type Box, project, type View } from "../floor";
import { type Sign } from "./crowd";

const COLOURS = ["#4a78cc", "#b9662f", "#3b8a62", "#8a5cc0", "#b8507c", "#2a828f"];
/** Of a 24 by 24 picture. */
const PHONE = new Path2D(
  "M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.5-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.3 0 .7-.3 1z",
);
const HEADSET = new Path2D(
  "M12 3a9 9 0 0 0-9 9v5a3 3 0 0 0 3 3h2.5v-7.500H5.400V12a6.600 6.600 0 0 1 13.200 0v.500H15.500V20H18a3 3 0 0 0 3-3v-5a9 9 0 0 0-9-9z",
);
/** Over the head, and how wide (units; at least so many pixels of the page). */
const UP = 1.42;
const WIDE = 0.34;
const LEAST = 11;

export function drawSigns(
  pen: OffscreenCanvasRenderingContext2D,
  signs: Sign[],
  view: View,
  box: Box,
  dpr: number,
  seen: (name: string) => number,
) {
  const k = pen.canvas.width / box.width;
  const size = Math.max(LEAST * dpr, WIDE * k);
  for (const { who, sign, set, seen: there, says } of signs) {
    const [x, y] = project([who.x, who.y, UP], view);
    // (whoever has a mark of their own gets this one beside it)
    const beside = who.doing === "work" || who.doing === "free" ? 0 : size * 1.1;
    const r = (size / 2) * (0.6 + 0.4 * there) * (1 + 0.16 * says);
    pen.save();
    pen.translate((x - box.left) * k + beside, (y - box.top) * k);
    pen.globalAlpha = there * seen(who.name);
    pen.fillStyle = COLOURS[sign];
    pen.beginPath();
    if (sign % 3 === 0) pen.arc(0, 0, r, 0, Math.PI * 2);
    else {
      const half = r * 0.9;
      if (sign % 3 === 2) pen.rotate(Math.PI / 4);
      pen.roundRect(-half, -half, half * 2, half * 2, half * 0.5);
      if (sign % 3 === 2) pen.rotate(-Math.PI / 4);
    }
    pen.fill();
    pen.scale((r * 1.15) / 24, (r * 1.15) / 24);
    pen.translate(-12, -12);
    pen.fillStyle = "#fff";
    pen.fill(set ? HEADSET : PHONE);
    pen.restore();
  }
}
