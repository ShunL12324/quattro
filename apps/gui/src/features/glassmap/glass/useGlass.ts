// The one canvas of the app goes from thread to thread with whoever shows a map: a context and its shaders are dear.
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { Show } from "../mapView";
import { openContext } from "./context";
import type { GlassScene } from "./scene";
import type { Moving, Stage } from "./stage";

/** After so long without a picture the words are shown, still without their cards. */
const EMPTY = 1500;
/** A graphics card that has drawn the glass once will do so again: it is asked again, each time a little later. Without
 *  any picture at all it is given up after so many errors. */
const AGAIN = { first: 600, most: 20_000 };
const MOST_FAILURES = 3;

let stage: Promise<Stage | null> | null = null;
/** There has been a context; a picture. */
let opened = false;
let drawn = false;
let failures = 0;

async function open(): Promise<Stage | null> {
  const canvas = document.createElement("canvas");
  const context = openContext(canvas);
  if (!context) {
    // (just after a context was lost there may be none for a moment)
    if (opened) throw new Error("no drawing context for now");
    return null;
  }
  opened = true;
  const { Stage } = await import("./stage");
  const made = new Stage(canvas, context);
  await made.prepare();
  return made;
}

/** Null: this computer cannot draw the glass. Fails if it could not this time. */
function theStage(): Promise<Stage | null> {
  stage ??= open().catch((e: unknown) => {
    stage = null;
    failures++;
    if (drawn || failures < MOST_FAILURES) throw e;
    console.warn("glass map: plain cards instead", e);
    return null;
  });
  return stage;
}

/** For the time before the first map is seen: what takes long is done by then. */
export function prepareGlass(): void {
  void theStage().catch(() => undefined);
}

/** What is there to be seen: nothing for a moment, the words alone, the glass with them, or plain cards. */
type Face = "empty" | "words" | "glass" | "plain";
interface Glass {
  face: Face;
  /** It can follow cards that move. */
  quick: boolean;
  show: Show;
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

/** `section`: the map; `holder`: where the picture goes. */
export function useGlass(
  section: RefObject<HTMLElement | null>,
  holder: RefObject<HTMLElement | null>,
  hidden: boolean,
  still: boolean,
): Glass {
  const [state, setState] = useState<{ face: Face; quick: boolean }>({ face: "empty", quick: false });
  const [here, setHere] = useState<Stage | null>(null);
  const waiting = useRef<GlassScene | null>(null);
  const day = useSyncExternalStore(onTheme, isDay);
  const ratio = usePixelRatio();

  useEffect(() => {
    let mine: Stage | null = null;
    let left = false;
    let again = 0;
    let pause = AGAIN.first;
    const words = () => setState((old) => (old.face === "empty" ? { face: "words", quick: false } : old));
    const late = window.setTimeout(words, EMPTY);
    const later = () => {
      if (left) return;
      again = window.setTimeout(attach, pause);
      pause = Math.min(AGAIN.most, pause * 2);
    };
    const take = (s: Stage | null) => {
      if (left || !holder.current) return;
      if (!s) {
        setState({ face: "plain", quick: false });
        return;
      }
      mine = s;
      holder.current.append(s.canvas);
      s.onLost = () => (stage = null);
      s.hooks = {
        ready(quick) {
          drawn = true;
          pause = AGAIN.first;
          setState((old) => (old.face === "glass" && old.quick === quick ? old : { face: "glass", quick }));
        },
        lost() {
          mine = null;
          setHere(null);
          setState({ face: "words", quick: false });
          later();
        },
      };
      setHere(s);
    };
    const attach = () => void theStage().then(take, later);
    attach();
    return () => {
      left = true;
      clearTimeout(late);
      clearTimeout(again);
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
    const el = section.current;
    if (!here || !el) return undefined;
    let inView = true;
    const wake = () => here.setAwake(!hidden && !document.hidden && inView);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      wake();
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", wake);
    wake();
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", wake);
      here.setAwake(false);
    };
  }, [here, hidden, section]);

  const show = useCallback(
    (scene: GlassScene, moving: Moving | null) => {
      waiting.current = scene;
      if (here && moving) return here.follow(scene, moving);
      here?.show(scene);
      return true;
    },
    [here],
  );
  return { ...state, show };
}
