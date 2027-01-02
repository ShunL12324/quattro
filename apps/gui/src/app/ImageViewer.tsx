// The built-in media viewer (「银雕」 darkroom): images and videos open here inside the app.
// In chat mode, ‹ › and ← → step chronologically through all images and videos in the group,
// loading older pages at the beginning without scrolling the conversation behind it.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { VideoPlayer } from "../features/media/VideoPlayer";
import { fullTime, shortWhen } from "../lib/format";
import { actions, useStore, type ViewerImage } from "../lib/store";
import { DialogLayer } from "../ui/Dialog";
import { tip } from "../ui/tooltip";
import { useImageStage, useViewerNavigation, useViewerShortcuts } from "./imageViewerHooks";

export function ImageViewer() {
  const viewer = useStore((s) => s.viewer);
  if (!viewer) return null;
  return <Viewer key={viewer.seq} />;
}

function ViewerBar({
  item,
  isVideo,
  videoError,
  openLabel,
  countLabel,
  onClose,
}: {
  item: ViewerImage;
  isVideo: boolean;
  videoError: boolean;
  openLabel: string;
  countLabel: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const who = item.sender ? (item.sender === "boss" ? t("common:role.you") : item.sender) : "";
  const origin = who ? (item.createdAt ? `${who} · ${shortWhen(item.createdAt)}` : who) : "";
  const originTitle = who ? (item.createdAt ? `${who} · ${fullTime(item.createdAt)}` : who) : undefined;
  return (
    <header className="viewer-bar">
      <Icon name={isVideo ? "video" : "image"} size="control" />
      <span className="viewer-name" {...tip(item.name, { clipped: true })}>
        {item.name}
      </span>
      {origin && (
        <span className="viewer-origin" {...tip(originTitle)}>
          {origin}
        </span>
      )}
      {countLabel && <span className="viewer-count">{countLabel}</span>}
      <span className="fill" />
      {item.open && !(isVideo && videoError) && (
        <button type="button" className="tool" aria-label={openLabel} {...tip(openLabel)} onClick={item.open}>
          <Icon name="external" size="control" />
        </button>
      )}
      <button
        type="button"
        className="tool"
        aria-label={t("common:action.close")}
        {...tip(t("common:action.close"))}
        onClick={onClose}
      >
        <Icon name="close" size="control" />
      </button>
    </header>
  );
}

function ViewerEdgeButtons({
  loadingOlder,
  canPrev,
  canNext,
  onStep,
}: {
  loadingOlder: boolean;
  canPrev: boolean;
  canNext: boolean;
  onStep: (step: -1 | 1) => void;
}) {
  const { t } = useTranslation("app");
  const prevLabel = loadingOlder ? t("viewer.loadingOlder") : t("viewer.previous");
  return (
    <>
      <button
        type="button"
        className="tool viewer-edge viewer-edge--prev"
        aria-label={prevLabel}
        {...tip(prevLabel)}
        disabled={!canPrev}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onStep(-1);
        }}
      >
        <Icon name={loadingOlder ? "loading" : "back"} size="control" />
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
          onStep(1);
        }}
      >
        <Icon name="next" size="control" />
      </button>
    </>
  );
}

function ViewerZoomTools({
  ready,
  zoomed,
  fit,
  scale,
  onGlide,
}: {
  ready: boolean;
  zoomed: boolean;
  fit: number;
  scale: number;
  onGlide: (next: number) => void;
}) {
  const { t } = useTranslation("app");
  return (
    <div className="viewer-tools">
      <button
        type="button"
        className="tool"
        aria-label={t("viewer.zoomOut")}
        {...tip(t("viewer.zoomOut"))}
        disabled={!ready}
        onClick={() => onGlide(scale / 1.25)}
      >
        <Icon name="zoomOut" size="control" />
      </button>
      <button
        type="button"
        className="viewer-zoom"
        {...tip(zoomed ? t("viewer.fit") : t("viewer.actual"))}
        onClick={() => onGlide(zoomed ? fit : 1)}
        disabled={!ready}
      >
        {Math.round(scale * 100)}%
      </button>
      <button
        type="button"
        className="tool"
        aria-label={t("viewer.zoomIn")}
        {...tip(t("viewer.zoomIn"))}
        disabled={!ready}
        onClick={() => onGlide(scale * 1.25)}
      >
        <Icon name="zoomIn" size="control" />
      </button>
      <button
        type="button"
        className="tool"
        aria-label={t("viewer.fit")}
        {...tip(t("viewer.fit"))}
        disabled={!ready}
        onClick={() => onGlide(fit)}
      >
        <Icon name="fit" size="control" />
      </button>
    </div>
  );
}

function Viewer() {
  const { t } = useTranslation(["app", "common"]);
  const viewer = useStore((s) => s.viewer)!;
  const [videoError, setVideoError] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => actions.viewImages(null), []);
  const resetStageRef = useRef(() => {});
  const resetViewState = useCallback(() => {
    resetStageRef.current();
    setVideoError(false);
  }, []);

  const nav = useViewerNavigation(viewer, resetViewState);
  const itemKey = nav.item.key ?? nav.item.src;
  const isVideo = nav.item.kind === "video";
  const stage = useImageStage(stageRef, isVideo, itemKey, close);
  useEffect(() => {
    resetStageRef.current = stage.reset;
  }, [stage.reset]);

  useViewerShortcuts({ isVideo, fit: stage.fit, scale: stage.scale, glide: stage.glide, go: nav.go });

  const openLabel = isVideo ? t("viewer.openPlayer") : t("viewer.openExternal");
  const countLabel =
    nav.index >= 0 && nav.showNav ? `${nav.index + 1} / ${nav.count}${nav.hasMoreOlder ? "+" : ""}` : null;

  const bar = (
    <ViewerBar
      item={nav.item}
      isVideo={isVideo}
      videoError={videoError}
      openLabel={openLabel}
      countLabel={countLabel}
      onClose={close}
    />
  );

  const edgeButtons = nav.showNav && (
    <ViewerEdgeButtons
      loadingOlder={nav.loadingOlder}
      canPrev={nav.canPrev}
      canNext={nav.canNext}
      onStep={(step) => void nav.go(step)}
    />
  );

  return (
    <DialogLayer title={nav.item.name} onClose={close} className="viewer-layer" focusField={false}>
      {isVideo ? (
        <VideoPlayer
          key={itemKey}
          src={nav.item.src}
          name={nav.item.name}
          autoPlayMuted={viewer.mode === "chat" && !nav.stepped}
          header={bar}
          stageOverlay={edgeButtons}
          openLabel={openLabel}
          onOpenExternal={nav.item.open}
          onClose={close}
          onErrorChange={setVideoError}
        />
      ) : (
        <div className="viewer">
          {bar}
          <div
            ref={stageRef}
            tabIndex={-1}
            className={`viewer-stage ${stage.zoomed ? "zoomed" : ""}`}
            onWheel={stage.onWheel}
            onPointerDown={stage.onPointerDown}
            onPointerMove={stage.onPointerMove}
            onPointerUp={stage.onPointerUp}
            onPointerCancel={stage.onPointerCancel}
          >
            {stage.failed ? (
              <span className="viewer-failed">{t("viewer.failed")}</span>
            ) : (
              <img
                key={itemKey}
                src={nav.item.src}
                alt={nav.item.name}
                draggable={false}
                className={stage.natural ? "ready" : ""}
                style={
                  stage.natural
                    ? {
                        width: stage.natural.w * stage.scale,
                        height: stage.natural.h * stage.scale,
                        transform: `translate(${stage.pan.x}px, ${stage.pan.y}px)`,
                      }
                    : undefined
                }
                onLoad={(e) => {
                  // an SVG without a size of its own reports 0
                  const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                  stage.setNatural(w && h ? { w, h } : { w: 800, h: 600 });
                }}
                onError={() => stage.setFailed(true)}
              />
            )}
            {edgeButtons}
          </div>
          {!stage.failed && (
            <ViewerZoomTools
              ready={Boolean(stage.natural)}
              zoomed={stage.zoomed}
              fit={stage.fit}
              scale={stage.scale}
              onGlide={stage.glide}
            />
          )}
        </div>
      )}
    </DialogLayer>
  );
}
