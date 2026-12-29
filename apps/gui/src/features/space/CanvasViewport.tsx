// Zoomable and 4-way pannable viewport for the thread task canvas (#card-1507, #card-1522).
import "./canvas-viewport.css";

import { type CSSProperties, type ReactNode, type Ref, useImperativeHandle } from "react";

import type { ViewportRect, ViewportSize, ViewportTransform } from "./canvas-viewport-math";
import {
  type CanvasViewportHandle,
  type ResetOptions,
  type RevealOptions,
  useCanvasViewport,
} from "./useCanvasViewport";

export type { CanvasViewportHandle, ResetOptions, RevealOptions, ViewportRect, ViewportSize, ViewportTransform };

export interface CanvasViewportProps {
  worldWidth: number;
  worldHeight: number;
  /** Project+thread key (e.g. `${project}:${zone.id}`). Changing resets camera; same key preserves pan/zoom across live updates, folds & resizes. */
  resetKey: string | number;
  /** World-space rect of active/urgent work (`ask` / `bad` / `run`) to frame first on oversized maps and Reset (`0`). */
  initialFocus?: ViewportRect | null;
  /** Optional extra padding around the world bounds (defaults to 0 because canvasLayout already includes outer margin). */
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
  ref?: Ref<CanvasViewportHandle>;
  children: ReactNode;
}

interface ViewportStyle extends CSSProperties {
  "--ft": string;
  "--fb": string;
}

interface StageStyle extends CSSProperties {
  "--canvas-scale": string;
}

export function CanvasViewport({
  worldWidth,
  worldHeight,
  resetKey,
  initialFocus,
  padding,
  bottomInset,
  ariaLabel,
  className,
  onViewportSize,
  onTransformChange,
  onBackgroundClick,
  onUserInteract,
  onUserReset,
  ref,
  children,
}: CanvasViewportProps) {
  const { viewportRef, transform, dragging, gliding, overflow, handle } = useCanvasViewport({
    worldWidth,
    worldHeight,
    resetKey,
    initialFocus,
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
  };

  const stageStyle: StageStyle = {
    width: worldWidth > 0 ? `${worldWidth}px` : undefined,
    height: worldHeight > 0 ? `${worldHeight}px` : undefined,
    transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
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
      <div className="cv-world" data-canvas-world="" style={stageStyle}>
        {children}
      </div>
    </div>
  );
}
