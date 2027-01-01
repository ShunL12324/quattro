// From the camera of the map to the rays of the shaders.
import type { MapCamera } from "./contract";

type Vec = readonly number[];
const cross = (a: Vec, b: Vec) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const withLength = (a: Vec, length: number) => a.map((x) => (x * length) / Math.hypot(...a));

/** True when two cameras differ only in which part of the picture the canvas shows. */
export const sameEye = (a: MapCamera, b: MapCamera): boolean =>
  a.fov === b.fov &&
  a.position.every((v, i) => v === b.position[i]) &&
  a.target.every((v, i) => v === b.target[i]) &&
  Math.abs(a.picture.width / a.picture.height - b.picture.width / b.picture.height) < 1e-3;

/** `part`: a pixel of the canvas times the first two, plus the last two, is its place in the picture, from -1 to 1. */
export function cameraRays(
  { position, target, fov, picture, view }: MapCamera,
  size: { width: number; height: number },
  pixels: { width: number; height: number },
) {
  const ahead = withLength(
    target.map((v, i) => v - position[i]),
    1,
  );
  const half = Math.tan((fov * Math.PI) / 360);
  const right = withLength(cross(ahead, [0, 1, 0]), (half * picture.width) / picture.height);
  const up = withLength(cross(right, ahead), half);
  const kx = 2 / (view.scale * picture.width);
  const ky = 2 / (view.scale * picture.height);
  const part = [
    (kx * size.width) / pixels.width,
    (ky * size.height) / pixels.height,
    -view.x * kx - 1,
    1 - (size.height - view.y) * ky,
  ];
  return { eye: position, ahead, right, up, part };
}
