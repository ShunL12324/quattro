// The GPU (Chromium's Graphite on Dawn, so WebView2) builds a drawing pipeline the first time a kind
// of paint is drawn, ~250 ms on this machine. The kit's control faces are gradients the main screen
// does not show, so the first dialog with a select, a switch or a primary button froze while it
// opened (#card-632). Once the app is idle after launch, those faces are drawn for a few frames,
// nearly transparent and out of reach, so that cost is paid then instead. The glass of the task map is
// prepared right after them: the first map is then there in half a second instead of more than two (#card-1991).
import { useEffect, useState } from "react";

import { prepareGlass } from "../features/glassmap/glass/useGlass";

/** How long after launch the faces are drawn, unless the app goes idle sooner. */
const WAIT = 1500;
/** How many frames they stay. */
const FRAMES = 3;

export function PaintWarmup() {
  const [stage, setStage] = useState<"wait" | "draw" | "done">("wait");
  useEffect(() => {
    if (stage === "wait") {
      const start = () => setStage("draw");
      if (typeof requestIdleCallback === "function") {
        const id = requestIdleCallback(start, { timeout: WAIT });
        return () => cancelIdleCallback(id);
      }
      const id = window.setTimeout(start, WAIT);
      return () => window.clearTimeout(id);
    }
    if (stage === "draw") {
      let id = 0;
      let left = FRAMES;
      const tick = () => (--left > 0 ? (id = requestAnimationFrame(tick)) : setStage("done"));
      id = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(id);
    }
    prepareGlass();
  }, [stage]);
  if (stage !== "draw") return null;
  return (
    <div className="paint-warmup" aria-hidden="true" inert>
      <span className="select-trigger" />
      <span className="btn primary" />
      <span className="toggle" role="switch" aria-checked="true" />
    </div>
  );
}
