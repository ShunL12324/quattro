// Zoomable and 4-way pannable viewport for the thread task canvas (#card-1507, #card-1522).
import "./canvas-viewport.css";

import { type CSSProperties, type ReactNode, type Ref, useImperativeHandle } from "react";

import type { ViewportRect, ViewportSize, ViewportSpace, ViewportTransform } from "./canvas-viewport-math";
import { type CanvasViewportHandle, useCanvasViewport } from "./useCanvasViewport";

export type { CanvasViewportHandle, ViewportRect, ViewportSize };

export interface CanvasViewportProps {
  worldWidth: number;
  worldHeight: number;
  /** Project+thread key (e.g. `${project}:${zone.id}`). Changing resets camera; same key preserves pan/zoom across live updates, folds & resizes. */
  resetKey: string | number;
  /** Camera the map opens with, and goes back to on `0`. Keep it stable while the map stays the same. */
  home?: (space: ViewportSpace) => ViewportTransform;
  /** While the camera is at home, go along when home moves (a live update). Off while somebody reads. */
  followHome?: boolean;
  /** Optional extra padding around the world bounds (defaults to 0 because the map already includes outer margin). */
  padding?: number;
  /** Optional height (px) occluded at the bottom of the viewport (e.g. floating detail card). */
  bottomInset?: number;
  ariaLabel?: string;
  className?: string;
  onViewportSize?: (size: ViewportSize) => void;
  onTransformChange?: (view: ViewportTransform) => void;
  onBackgroundClick?: () => void;
  /** Fires only on user-initiated pan/zoom (never on automatic reset, reveal, anchor shift, or resize). */
  onUserInteract?: () => void;
  /** Fires when the user presses `0` to reset the camera. */
  onUserReset?: () => void;
  /** What lies behind the map and fills the view; the dots when there is nothing else. */
  backdrop?: ReactNode;
  ref?: Ref<CanvasViewportHandle>;
  children: ReactNode;
}

interface ViewportStyle extends CSSProperties {
  "--ft": string;
  "--fb": string;
  "--fl": string;
  "--fr": string;
  "--dot-gap": string;
  "--dot-at": string;
}

interface StageStyle extends CSSProperties {
  "--cam-x": string;
  "--cam-y": string;
  "--cam-scale": number;
  "--canvas-scale": string;
}

const DOT_GAP = 24;
const DOT_GAP_MIN = 16;

/** The dots move and scale with the map, but never get closer than is calm to look at. */
function dotGap(scale: number): number {
  let gap = DOT_GAP * scale;
  while (gap < DOT_GAP_MIN) gap *= 2;
  return gap;
}

export function CanvasViewport({
  worldWidth,
  worldHeight,
  resetKey,
  home,
  followHome,
  padding,
  bottomInset,
  ariaLabel,
  className,
  onViewportSize,
  onTransformChange,
  onBackgroundClick,
  onUserInteract,
  onUserReset,
  backdrop,
  ref,
  children,
}: CanvasViewportProps) {
  const { viewportRef, transform, dragging, gliding, overflow, handle } = useCanvasViewport({
    worldWidth,
    worldHeight,
    resetKey,
    home,
    followHome,
    padding,
    bottomInset,
    onViewportSize,
    onTransformChange,
    onBackgroundClick,
    onUserInteract,
    onUserReset,
  });

  useImperativeHandle(ref, () => handle, [handle]);

  const viewportStyle: ViewportStyle = {
    "--ft": overflow.top ? "16px" : "0px",
    "--fb": overflow.bottom ? "16px" : "0px",
    "--fl": overflow.left ? "16px" : "0px",
    "--fr": overflow.right ? "16px" : "0px",
    "--dot-gap": `${dotGap(transform.scale)}px`,
    "--dot-at": `${transform.x}px ${transform.y}px`,
  };

  const stageStyle: StageStyle = {
    width: worldWidth > 0 ? `${worldWidth}px` : undefined,
    height: worldHeight > 0 ? `${worldHeight}px` : undefined,
    "--cam-x": `${transform.x}px`,
    "--cam-y": `${transform.y}px`,
    "--cam-scale": transform.scale,
    "--canvas-scale": transform.scale.toFixed(4),
  };

  return (
    <div
      ref={viewportRef}
      className={className ? `cv-viewport ${className}` : "cv-viewport"}
      style={viewportStyle}
      role="region"
      aria-label={ariaLabel}
      // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- scrollable/pannable canvas region must be keyboard focusable for arrow pan and zoom keys
      tabIndex={0}
      data-canvas-viewport=""
      data-scale={transform.scale.toFixed(3)}
      data-pan-x={Math.round(transform.x)}
      data-pan-y={Math.round(transform.y)}
      data-dragging={dragging ? "1" : undefined}
      data-gliding={gliding ? "1" : undefined}
    >
      {backdrop ?? <div className="cv-dots" aria-hidden="true" />}
      <div className="cv-world" data-canvas-world="" style={stageStyle}>
        {children}
      </div>
    </div>
  );
}
