// The built-in image viewer (「银雕」 darkroom): any image in the app opens here, never in the
// system's viewer. Fits the window at first; a click on the image zooms in there (and back), the
// wheel zooms around the pointer, dragging pans, a click beside it closes, ← → step through images.
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { actions, useStore } from "../lib/store";
import { DialogLayer } from "../ui/Dialog";

const MAX_SCALE = 8;
/** Room the fitted image leaves around it (header band above, floating toolbar below). */
const FIT_PAD = { x: 80, y: 140 };

export function ImageViewer() {
  const viewer = useStore((s) => s.viewer);
  if (!viewer) return null;
  return <Viewer key={viewer.seq} />;
}

function Viewer() {
  const { t } = useTranslation(["app", "common"]);
  const viewer = useStore((s) => s.viewer)!;
  const [index, setIndex] = useState(viewer.index);
  const item = viewer.images[index];
  const count = viewer.images.length;
  const stage = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  // null = fitted to the window
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [box, setBox] = useState({ w: window.innerWidth, h: window.innerHeight });
  const drag = useRef<{ x: number; y: number; px: number; py: number; moved: boolean; onImage: boolean } | null>(null);

  useEffect(() => {
    const el = stage.current!;
    const observer = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fit = natural ? Math.min(1, (box.w - FIT_PAD.x) / natural.w, (box.h - FIT_PAD.y) / natural.h) : 1;
  const scale = zoom ?? fit;

  const go = (step: number) => {
    if (count < 2) return;
    setIndex((i) => (i + step + count) % count);
    setNatural(null);
    setFailed(false);
    setZoom(null);
    setPan({ x: 0, y: 0 });
  };
  /** Zooms to `next`, keeping the point under (cx, cy) (relative to the stage's centre) in place. */
  const zoomTo = (next: number, cx = 0, cy = 0) => {
    const s = Math.min(MAX_SCALE, Math.max(Math.min(fit, 0.1), next));
    if (s <= fit) {
      setZoom(null);
      setPan({ x: 0, y: 0 });
      return;
    }
    setPan((p) => ({ x: cx - ((cx - p.x) * s) / scale, y: cy - ((cy - p.y) * s) / scale }));
    setZoom(s);
  };
  const fromCentre = (e: { clientX: number; clientY: number }) => {
    const r = stage.current!.getBoundingClientRect();
    return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2] as const;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "0") zoomTo(fit);
      else if (e.key === "+" || e.key === "=") zoomTo(scale * 1.25);
      else if (e.key === "-") zoomTo(scale / 1.25);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    // pointer capture makes the stage the target of what follows, so where it started is kept here
    const onImage = e.target instanceof HTMLImageElement;
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false, onImage };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    if (zoom !== null) setPan({ x: d.px + dx, y: d.py + dy });
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    // a plain click beside the image closes the viewer; on it, zooms in at that point or back to fit
    if (!d.onImage) actions.viewImages(null);
    else if (natural) {
      const [cx, cy] = fromCentre(e);
      if (zoom !== null) zoomTo(fit);
      else zoomTo(Math.max(1, fit * 2), cx, cy);
    }
  };

  const zoomed = zoom !== null;
  return (
    <DialogLayer title={item.name} onClose={() => actions.viewImages(null)} className="viewer-layer">
      <div className="viewer">
        <header className="viewer-bar">
          <Icon name="image" size={18} />
          <span className="viewer-name" title={item.name}>
            {item.name}
          </span>
          {count > 1 && (
            <span className="viewer-count">
              {index + 1} / {count}
            </span>
          )}
          <span className="fill" />
          <button
            type="button"
            className="tool"
            aria-label={t("common:action.close")}
            title={t("common:action.close")}
            onClick={() => actions.viewImages(null)}
          >
            <Icon name="close" size={16} />
          </button>
        </header>
        <div
          ref={stage}
          className={`viewer-stage ${zoomed ? "zoomed" : ""}`}
          onWheel={(e) => {
            if (!natural) return;
            const [cx, cy] = fromCentre(e);
            zoomTo(scale * Math.exp(-e.deltaY * 0.0015), cx, cy);
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (drag.current = null)}
        >
          {count > 1 && (
            <button
              type="button"
              className="tool viewer-edge viewer-edge--prev"
              aria-label={t("viewer.previous")}
              title={t("viewer.previous")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => go(-1)}
            >
              <Icon name="back" size={18} />
            </button>
          )}
          {failed ? (
            <span className="viewer-failed">{t("viewer.failed")}</span>
          ) : (
            <img
              key={item.src}
              src={item.src}
              alt={item.name}
              draggable={false}
              className={natural ? "ready" : ""}
              style={
                natural
                  ? {
                      width: natural.w * scale,
                      height: natural.h * scale,
                      transform: `translate(${pan.x}px, ${pan.y}px)`,
                    }
                  : undefined
              }
              onLoad={(e) => {
                // an SVG without a size of its own reports 0
                const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                setNatural(w && h ? { w, h } : { w: 800, h: 600 });
              }}
              onError={() => setFailed(true)}
            />
          )}
          {count > 1 && (
            <button
              type="button"
              className="tool viewer-edge viewer-edge--next"
              aria-label={t("viewer.next")}
              title={t("viewer.next")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => go(1)}
            >
              <Icon name="next" size={18} />
            </button>
          )}
        </div>
        <div className="viewer-tools">
          <button
            type="button"
            className="tool"
            aria-label={t("viewer.zoomOut")}
            title={t("viewer.zoomOut")}
            disabled={!natural}
            onClick={() => zoomTo(scale / 1.25)}
          >
            <Icon name="zoomOut" size={16} />
          </button>
          <button
            type="button"
            className="viewer-zoom"
            title={zoomed ? t("viewer.fit") : t("viewer.actual")}
            onClick={() => zoomTo(zoomed ? fit : 1)}
            disabled={!natural}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="tool"
            aria-label={t("viewer.zoomIn")}
            title={t("viewer.zoomIn")}
            disabled={!natural}
            onClick={() => zoomTo(scale * 1.25)}
          >
            <Icon name="zoomIn" size={16} />
          </button>
          <button
            type="button"
            className="tool"
            aria-label={t("viewer.fit")}
            title={t("viewer.fit")}
            disabled={!natural}
            onClick={() => zoomTo(fit)}
          >
            <Icon name="fit" size={16} />
          </button>
          {item.open && (
            <button
              type="button"
              className="tool"
              aria-label={t("viewer.openExternal")}
              title={t("viewer.openExternal")}
              onClick={item.open}
            >
              <Icon name="external" size={16} />
            </button>
          )}
        </div>
      </div>
    </DialogLayer>
  );
}
