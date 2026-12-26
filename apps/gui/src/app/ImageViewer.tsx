// The built-in media viewer (「银雕」 darkroom): images and videos open here inside the app.
// In chat mode, ‹ › and ← → step chronologically through all images and videos in the group,
// loading older pages at the beginning without scrolling the conversation behind it.
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { animate } from "../design/motion";
import { collectGroupMedia } from "../features/media/chatMedia";
import { VideoPlayer } from "../features/media/VideoPlayer";
import { fullTime, shortWhen } from "../lib/format";
import { actions, getState, useStore } from "../lib/store";
import { DialogLayer } from "../ui/Dialog";
import { tip } from "../ui/tooltip";

const MAX_SCALE = 8;
/** Room the fitted image leaves around it (header band above, floating toolbar below). */
const FIT_PAD = { x: 80, y: 140 };
/** Initial conversation snapshot size from the daemon (`api.rs`). */
const INITIAL_SNAPSHOT = 200;

export function ImageViewer() {
  const viewer = useStore((s) => s.viewer);
  if (!viewer) return null;
  return <Viewer key={viewer.seq} />;
}

function Viewer() {
  const { t } = useTranslation(["app", "common"]);
  const viewer = useStore((s) => s.viewer)!;
  const api = useStore((s) => s.api);
  const chatGroupId = viewer.mode === "chat" ? viewer.groupId : null;
  const messages = useStore((s) => (chatGroupId !== null ? s.messages[chatGroupId] : undefined));
  const cwd = useStore((s) => (chatGroupId !== null ? (s.groups.find((g) => g.id === chatGroupId)?.cwd ?? "") : ""));

  const items = useMemo(() => {
    if (viewer.mode === "static") return viewer.images;
    if (!api || !messages) return [viewer.fallback];
    const list = collectGroupMedia(messages, api, viewer.groupId, cwd);
    return list.length ? list : [viewer.fallback];
  }, [viewer, api, messages, cwd]);

  const [staticIndex, setStaticIndex] = useState(() => (viewer.mode === "static" ? viewer.index : 0));
  const [currentKey, setCurrentKey] = useState(() => (viewer.mode === "chat" ? viewer.initialKey : ""));
  const [stepped, setStepped] = useState(false);
  const [reachedStart, setReachedStart] = useState(() =>
    viewer.mode === "chat" ? (getState().messages[viewer.groupId]?.length ?? 0) < INITIAL_SNAPSHOT : true,
  );
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [videoError, setVideoError] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const index = useMemo(() => {
    if (viewer.mode === "static") return Math.min(Math.max(0, staticIndex), Math.max(0, items.length - 1));
    return items.findIndex((x) => (x.key ?? x.src) === currentKey);
  }, [viewer.mode, staticIndex, items, currentKey]);

  const item = index >= 0 ? items[index] : viewer.mode === "chat" ? viewer.fallback : items[0];
  const itemKey = item.key ?? item.src;
  const isVideo = item.kind === "video";
  const count = items.length;
  const hasMoreOlder = viewer.mode === "chat" && !reachedStart;
  const showNav = count > 1 || hasMoreOlder;
  const canPrev = index > 0 || (index === 0 && hasMoreOlder && !loadingOlder);
  const canNext = index >= 0 && index < count - 1;

  const stage = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  // null = fitted to the window
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [box, setBox] = useState({ w: window.innerWidth, h: window.innerHeight });
  const drag = useRef<{ x: number; y: number; px: number; py: number; moved: boolean; onImage: boolean } | null>(null);

  useEffect(() => {
    if (isVideo) return;
    const el = stage.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isVideo, itemKey]);

  const fit = natural ? Math.min(1, (box.w - FIT_PAD.x) / natural.w, (box.h - FIT_PAD.y) / natural.h) : 1;
  const scale = zoom ?? fit;

  const resetViewState = useCallback(() => {
    setNatural(null);
    setFailed(false);
    setZoom(null);
    setPan({ x: 0, y: 0 });
    setVideoError(false);
  }, []);

  const close = useCallback(() => actions.viewImages(null), []);

  const go = useCallback(
    async (step: -1 | 1) => {
      if (loadingOlder) return;
      if (viewer.mode === "static") {
        const next = index + step;
        if (next < 0 || next >= items.length) return;
        setStaticIndex(next);
        setStepped(true);
        resetViewState();
        return;
      }
      if (index < 0) return;
      const next = index + step;
      if (next >= 0 && next < items.length) {
        const target = items[next];
        setCurrentKey(target.key ?? target.src);
        setStepped(true);
        resetViewState();
        return;
      }
      if (step < 0 && !reachedStart && api) {
        const anchorKey = currentKey;
        setLoadingOlder(true);
        try {
          while (mountedRef.current) {
            const more = await actions.loadOlder(viewer.groupId, INITIAL_SNAPSHOT);
            if (!mountedRef.current) return;
            const freshMsgs = getState().messages[viewer.groupId] ?? [];
            const freshCwd = getState().groups.find((g) => g.id === viewer.groupId)?.cwd ?? cwd;
            const freshItems = collectGroupMedia(freshMsgs, api, viewer.groupId, freshCwd);
            const anchorIdx = freshItems.findIndex((x) => (x.key ?? x.src) === anchorKey);
            if (anchorIdx > 0) {
              const target = freshItems[anchorIdx - 1];
              setCurrentKey(target.key ?? target.src);
              setStepped(true);
              resetViewState();
              return;
            }
            if (!more) {
              setReachedStart(true);
              return;
            }
          }
        } finally {
          if (mountedRef.current) setLoadingOlder(false);
        }
      }
    },
    [loadingOlder, viewer, index, items, reachedStart, api, currentKey, cwd, resetViewState],
  );

  // a zoom by one step (a button, a key, a click) travels there from where the image is now, also when
  // the last one is still on its way; the wheel follows the hand at once
  const from = useRef<DOMRect | null>(null);
  const glide = (next: number, cx = 0, cy = 0) => {
    from.current = stage.current?.querySelector("img")?.getBoundingClientRect() ?? null;
    zoomTo(next, cx, cy);
  };
  useLayoutEffect(() => {
    const was = from.current;
    from.current = null;
    const img = stage.current?.querySelector("img");
    if (!img) return;
    // what follows starts from the image's own place (transitions of its opacity go on)
    for (const run of img.getAnimations()) if (!(run instanceof CSSTransition)) run.cancel();
    if (!was?.width) return;
    const now = img.getBoundingClientRect();
    if (!now.width) return;
    const dx = was.x + was.width / 2 - (now.x + now.width / 2);
    const dy = was.y + was.height / 2 - (now.y + now.height / 2);
    animate(
      img,
      [
        { translate: `${dx}px ${dy}px`, scale: String(was.width / now.width) },
        { translate: "0 0", scale: "1" },
      ],
      "step",
      "ease",
    );
  }, [zoom, pan]);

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
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
        return;
      if (document.fullscreenElement) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (target?.matches(".media-frame, .media-seek input, .media-volume input")) return;
        if (target?.closest("input, textarea, select")) return;
        e.preventDefault();
        void go(e.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (isVideo) return;
      if (target?.closest("input, textarea, select")) return;
      if (e.key === "0") glide(fit);
      else if (e.key === "+" || e.key === "=") glide(scale * 1.25);
      else if (e.key === "-") glide(scale / 1.25);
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
    if (!d.onImage) close();
    else if (natural) {
      const [cx, cy] = fromCentre(e);
      if (zoom !== null) glide(fit);
      else glide(Math.max(1, fit * 2), cx, cy);
    }
  };

  const who = item.sender ? (item.sender === "boss" ? t("common:role.you") : item.sender) : "";
  const origin = who ? (item.createdAt ? `${who} · ${shortWhen(item.createdAt)}` : who) : "";
  const originTitle = who ? (item.createdAt ? `${who} · ${fullTime(item.createdAt)}` : who) : undefined;
  const openLabel = isVideo ? t("viewer.openPlayer") : t("viewer.openExternal");
  const showCount = index >= 0 && showNav;
  const countLabel = `${index + 1} / ${count}${hasMoreOlder ? "+" : ""}`;

  const bar = (
    <header className="viewer-bar">
      <Icon name={isVideo ? "video" : "image"} size={18} />
      <span className="viewer-name" {...tip(item.name, { clipped: true })}>
        {item.name}
      </span>
      {origin && (
        <span className="viewer-origin" {...tip(originTitle)}>
          {origin}
        </span>
      )}
      {showCount && <span className="viewer-count">{countLabel}</span>}
      <span className="fill" />
      {item.open && !(isVideo && videoError) && (
        <button type="button" className="tool" aria-label={openLabel} {...tip(openLabel)} onClick={item.open}>
          <Icon name="external" size={16} />
        </button>
      )}
      <button
        type="button"
        className="tool"
        aria-label={t("common:action.close")}
        {...tip(t("common:action.close"))}
        onClick={close}
      >
        <Icon name="close" size={16} />
      </button>
    </header>
  );

  const edgeButtons = showNav && (
    <>
      <button
        type="button"
        className="tool viewer-edge viewer-edge--prev"
        aria-label={loadingOlder ? t("viewer.loadingOlder") : t("viewer.previous")}
        {...tip(loadingOlder ? t("viewer.loadingOlder") : t("viewer.previous"))}
        disabled={!canPrev}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          void go(-1);
        }}
      >
        <Icon name={loadingOlder ? "loading" : "back"} size={18} />
      </button>
      <button
        type="button"
        className="tool viewer-edge viewer-edge--next"
        aria-label={t("viewer.next")}
        {...tip(t("viewer.next"))}
        disabled={!canNext}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          void go(1);
        }}
      >
        <Icon name="next" size={18} />
      </button>
    </>
  );

  const zoomed = zoom !== null;
  return (
    <DialogLayer title={item.name} onClose={close} className="viewer-layer" focusField={false}>
      {isVideo ? (
        <VideoPlayer
          key={itemKey}
          src={item.src}
          name={item.name}
          autoPlayMuted={viewer.mode === "chat" && !stepped}
          header={bar}
          stageOverlay={edgeButtons}
          openLabel={openLabel}
          onOpenExternal={item.open}
          onClose={close}
          onErrorChange={setVideoError}
        />
      ) : (
        <div className="viewer">
          {bar}
          <div
            ref={stage}
            tabIndex={-1}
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
            {failed ? (
              <span className="viewer-failed">{t("viewer.failed")}</span>
            ) : (
              <img
                key={itemKey}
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
            {edgeButtons}
          </div>
          {!failed && (
            <div className="viewer-tools">
              <button
                type="button"
                className="tool"
                aria-label={t("viewer.zoomOut")}
                {...tip(t("viewer.zoomOut"))}
                disabled={!natural}
                onClick={() => glide(scale / 1.25)}
              >
                <Icon name="zoomOut" size={16} />
              </button>
              <button
                type="button"
                className="viewer-zoom"
                {...tip(zoomed ? t("viewer.fit") : t("viewer.actual"))}
                onClick={() => glide(zoomed ? fit : 1)}
                disabled={!natural}
              >
                {Math.round(scale * 100)}%
              </button>
              <button
                type="button"
                className="tool"
                aria-label={t("viewer.zoomIn")}
                {...tip(t("viewer.zoomIn"))}
                disabled={!natural}
                onClick={() => glide(scale * 1.25)}
              >
                <Icon name="zoomIn" size={16} />
              </button>
              <button
                type="button"
                className="tool"
                aria-label={t("viewer.fit")}
                {...tip(t("viewer.fit"))}
                disabled={!natural}
                onClick={() => glide(fit)}
              >
                <Icon name="fit" size={16} />
              </button>
            </div>
          )}
        </div>
      )}
    </DialogLayer>
  );
}
