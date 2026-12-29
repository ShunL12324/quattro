// Live animated 3D character for task cards and portrait details: reuses Quattro's real People
// rigs through one shared lazy WebGL stage, falling back cleanly to the static Avatar portrait.
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { Avatar } from "../../design";
import { isActAnimatedByDefault, resolveActorAct, resolveActorFigure } from "./actor-poses";
import { type ActorHandle, isActorWebGLAvailable, registerActorCanvas, subscribeActorWebGL } from "./actor-stage";
import type { Act } from "./figures";

export interface TaskActorProps {
  /** Member figure id from `design/figures.ts` (e.g. "xiaoyu", "fang", "hao"). */
  figure: string;
  /** Optional seed for figure derivation and static Avatar fallback when `figure` is unknown. */
  seed?: string;
  /** Pose from `figures-poses.ts` — typically `actorActForJob(job, now)`. */
  act: Act;
  /** They sit on the ground whatever they do. */
  sits?: boolean;
  /** Square CSS size in px (e.g. 46–58 on cards, 96 in portrait/detail). Defaults to 48. */
  size?: number;
  /** Current `CanvasViewport` zoom scale (default 1). Keeps zoomed characters crisp up to 256px backing cap. */
  scale?: number;
  /** Run ongoing frames while visible (defaults to true for active acts, false for idle/quiet poses). */
  animated?: boolean;
  /** Optional scroll/clip container for IntersectionObserver (default null = browser viewport). */
  observerRoot?: Element | null;
  /** Optional yaw override in radians. */
  turn?: number;
  /** Optional accessible label; omitted => `aria-hidden="true"` (safe inside a named `<button>`). */
  label?: string;
  className?: string;
}

function avatarSizeFor(px: number): "sm" | "md" | "lg" | "xl" | "xxl" {
  if (px >= 84) return "xxl";
  if (px >= 64) return "xl";
  if (px >= 48) return "lg";
  if (px >= 32) return "md";
  return "sm";
}

export function TaskActor({
  figure,
  seed,
  act,
  sits,
  size = 48,
  scale = 1,
  animated,
  observerRoot = null,
  turn,
  label,
  className,
}: TaskActorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<ActorHandle | null>(null);
  const webglAvailable = useSyncExternalStore(subscribeActorWebGL, isActorWebGLAvailable, isActorWebGLAvailable);

  const resolvedFigure = resolveActorFigure(figure, seed);
  const resolvedAct = resolveActorAct(act);
  const shouldAnimate = animated ?? isActAnimatedByDefault(resolvedAct);
  const cssSize = Math.max(1, Math.round(size));

  useLayoutEffect(() => {
    if (!webglAvailable) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const opts = {
      figure: resolvedFigure,
      seed,
      act: resolvedAct,
      sits,
      size: cssSize,
      scale,
      animated: shouldAnimate,
      turn,
      observerRoot,
    };
    if (!handleRef.current) {
      handleRef.current = registerActorCanvas(canvas, opts);
    } else {
      handleRef.current.update(opts);
    }
  }, [webglAvailable, resolvedFigure, seed, resolvedAct, sits, cssSize, scale, shouldAnimate, turn, observerRoot]);

  useLayoutEffect(() => {
    return () => {
      handleRef.current?.dispose();
      handleRef.current = null;
    };
  }, [webglAvailable]);

  const a11y = label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": true as const };

  if (!webglAvailable) {
    return (
      <span
        className={className ? `fp-actor is-fallback ${className}` : "fp-actor is-fallback"}
        style={{
          width: cssSize,
          height: cssSize,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flex: "none",
        }}
        data-task-actor={resolvedFigure}
        data-act={resolvedAct}
        data-actor-act={resolvedAct}
        data-actor-mode="fallback"
        data-actor-animated={shouldAnimate ? "1" : "0"}
        {...a11y}
      >
        <Avatar form={resolvedFigure} seed={seed} size={avatarSizeFor(cssSize)} working={false} />
      </span>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      className={className ? `fp-actor ${className}` : "fp-actor"}
      style={{ width: cssSize, height: cssSize, display: "block", flex: "none" }}
      data-task-actor={resolvedFigure}
      data-act={resolvedAct}
      data-actor-act={resolvedAct}
      data-actor-mode="live"
      data-actor-animated={shouldAnimate ? "1" : "0"}
      {...a11y}
    />
  );
}
