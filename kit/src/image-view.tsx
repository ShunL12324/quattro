import { Tool } from "./controls.tsx";
import { Layer } from "./layer.tsx";

/** Outside the scrolling tree, so folding or clipping a branch cannot clip the image. */
export function ImageView(p: { src: string; alt: string; closeLabel: string; onClose: () => void }) {
  return (
    <Layer className="image-view" label={p.alt || p.closeLabel} dismiss onClose={p.onClose}>
      <Tool icon="close" label={p.closeLabel} onClick={p.onClose} />
      <img src={p.src} alt={p.alt} />
    </Layer>
  );
}
