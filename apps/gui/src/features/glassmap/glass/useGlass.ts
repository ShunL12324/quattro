// The one canvas of the app goes from thread to thread with whoever shows a map: a context and its shaders are dear.
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { openContext } from "./context";
import type { GlassScene } from "./scene";
import type { Stage } from "./stage";

/** No picture after so long: this time the plain cards stay. The next opening tries again. */
const PATIENCE = 8000;
const MOST_FAILURES = 3;

let stage: Promise<Stage | null> | null = null;
let failures = 0;

async function open(): Promise<Stage | null> {
  const canvas = document.createElement("canvas");
  const context = openContext(canvas);
  if (!context) {
    failures = MOST_FAILURES;
    return null;
  }
  const { Stage } = await import("./stage");
  const made = new Stage(canvas, context);
  await made.prepare();
  return made;
}

function theStage(): Promise<Stage | null> {
  if (failures >= MOST_FAILURES) return Promise.resolve(null);
  return (stage ??= open().catch((e: unknown) => {
    failures++;
    stage = null;
    console.warn("glass map: plain cards instead", e);
    return null;
  }));
}

export interface Glass {
  /** A picture is there and is the right one. */
  on: boolean;
  /** It can follow cards that move. */
  quick: boolean;
  show(scene: GlassScene): void;
}

/** The theme the page shows: it changes a moment after the preference, and with the system without any preference. */
const isDay = () => document.documentElement.dataset.theme === "paper";
function onTheme(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

function usePixelRatio(): number {
  const [ratio, setRatio] = useState(devicePixelRatio);
  useEffect(() => {
    const read = () => setRatio(devicePixelRatio);
    const media = matchMedia(`(resolution: ${ratio}dppx)`);
    media.addEventListener("change", read);
    return () => media.removeEventListener("change", read);
  }, [ratio]);
  return ratio;
}

/** `scroller`: what the map scrolls in; `holder`: where the picture goes. */
export function useGlass(
  scroller: RefObject<HTMLElement | null>,
  holder: RefObject<HTMLElement | null>,
  hidden: boolean,
  still: boolean,
): Glass {
  const [state, setState] = useState({ on: false, quick: false });
  const [here, setHere] = useState<Stage | null>(null);
  const waiting = useRef<GlassScene | null>(null);
  const day = useSyncExternalStore(onTheme, isDay);
  const ratio = usePixelRatio();

  useEffect(() => {
    let mine: Stage | null = null;
    let left = false;
    let patience = 0;
    const giveUp = () => {
      stage = null;
      setHere(null);
      setState({ on: false, quick: false });
    };
    void theStage().then((s) => {
      if (!s || left || !holder.current) return;
      mine = s;
      holder.current.append(s.canvas);
      s.hooks = {
        ready(quick) {
          clearTimeout(patience);
          setState((old) => (old.on && old.quick === quick ? old : { on: true, quick }));
        },
        failed() {
          failures++;
          giveUp();
        },
      };
      if (!s.proven)
        patience = window.setTimeout(() => {
          s.dispose();
          giveUp();
        }, PATIENCE);
      setHere(s);
    });
    return () => {
      left = true;
      clearTimeout(patience);
      if (!mine) return;
      mine.hooks = null;
      mine.setAwake(false);
      mine.canvas.remove();
    };
  }, [holder]);

  useLayoutEffect(() => {
    if (!here) return;
    here.setLook(day, ratio, still);
    if (waiting.current) here.show(waiting.current);
  }, [here, day, ratio, still]);

  useEffect(() => {
    const el = scroller.current;
    if (!here || !el) return undefined;
    let inView = true;
    const wake = () => here.setAwake(!hidden && !document.hidden && inView);
    const look = () => here.setSeen({ top: el.scrollTop, bottom: el.scrollTop + el.clientHeight });
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      wake();
    });
    observer.observe(el);
    el.addEventListener("scroll", look, { passive: true });
    document.addEventListener("visibilitychange", wake);
    look();
    wake();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", look);
      document.removeEventListener("visibilitychange", wake);
      here.setAwake(false);
    };
  }, [here, hidden, scroller]);

  const show = useCallback(
    (scene: GlassScene) => {
      waiting.current = scene;
      here?.show(scene);
    },
    [here],
  );
  return { ...state, show };
}
