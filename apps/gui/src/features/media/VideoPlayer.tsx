// In-app video player (design/css/media.css, design/js/pages/media.js):
// shared by the full-window darkroom viewer (ImageViewer.tsx) and the 文件 preview modal
// (.viewer--inline in FilesTab.tsx). Drives all controls from real HTMLVideoElement events,
// supports Range seeking, hover time peek, volume/mute, speed cycle, fullscreen, and
// unsupported-codec fallback with "open in system player".
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { tip } from "../../ui/tooltip";
import { bufferedPercent, formatMediaClock, nextPlaybackRate, readBufferedRanges } from "./chatMedia";

const DEFAULT_VOLUME = 65;

interface PeekPoint {
  pct: number;
  time: number;
}

export function VideoPlayer({
  src,
  name,
  inline = false,
  autoPlayMuted = false,
  header,
  stageOverlay,
  openLabel,
  onOpenExternal,
  onClose,
  onErrorChange,
}: {
  src: string;
  name: string;
  /** True inside the 文件 preview modal (adds `.viewer--inline`, no header bar, no backdrop close). */
  inline?: boolean;
  /** Chat attachments open playing silently; 文件 preview and stepped items start paused. */
  autoPlayMuted?: boolean;
  /** Viewer header bar (omitted in inline mode). */
  header?: ReactNode;
  /** Prev / next edge buttons rendered inside `.viewer-stage` (full viewer only). */
  stageOverlay?: ReactNode;
  openLabel?: string;
  onOpenExternal?: () => void;
  onClose?: () => void;
  onErrorChange?: (failed: boolean) => void;
}) {
  const { t } = useTranslation("app");
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playback = useVideoPlayback({ rootRef, stageRef, videoRef, src, autoPlayMuted, onErrorChange });

  return (
    <div ref={rootRef} className={`viewer viewer--video${inline ? " viewer--inline" : ""}`}>
      {!inline && header}
      {/* eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- clicking the backdrop closes the lightbox; keyboard users close via Escape */}
      <div
        ref={stageRef}
        tabIndex={-1}
        className="viewer-stage"
        onClick={(e) => {
          if (!inline && onClose && e.target === e.currentTarget && !playback.isFullscreen) onClose();
        }}
      >
        {playback.failed ? (
          <VideoUnsupported openLabel={openLabel} onOpenExternal={onOpenExternal} />
        ) : (
          <VideoFrame
            videoRef={videoRef}
            src={src}
            name={name}
            ready={playback.ready}
            failed={playback.failed}
            onTogglePlay={playback.togglePlay}
            onToggleFullscreen={playback.toggleFullscreen}
            onMarkFailed={playback.markFailed}
            onSyncBuffer={playback.syncBuffer}
            onDuration={playback.setDuration}
            onCurrentTime={playback.setCurrentTime}
            onReady={playback.setReady}
            onPlaying={playback.setPlaying}
            onBuffering={playback.setBuffering}
          />
        )}
        {!playback.failed && (!playback.ready || playback.buffering) && (
          <div className="media-status" role="status">
            <Icon name="loading" size="control" />
            {!playback.ready ? t("viewer.loadingVideo") : t("viewer.buffering")}
          </div>
        )}
        {!inline && stageOverlay}
      </div>
      {!playback.failed && playback.ready && (
        <VideoControls
          playing={playback.playing}
          currentTime={playback.currentTime}
          duration={playback.duration}
          bufferedPct={playback.bufferedPct}
          muted={playback.muted}
          volume={playback.volume}
          rate={playback.rate}
          isFullscreen={playback.isFullscreen}
          peek={playback.peek}
          onTogglePlay={playback.togglePlay}
          onSeek={playback.seekTo}
          onPeekChange={playback.setPeek}
          onToggleMute={playback.toggleMute}
          onVolumeChange={playback.setVolumePct}
          onCycleSpeed={playback.cycleSpeed}
          onToggleFullscreen={playback.toggleFullscreen}
        />
      )}
    </div>
  );
}

function useVideoPlayback({
  rootRef,
  stageRef,
  videoRef,
  src,
  autoPlayMuted,
  onErrorChange,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  src: string;
  autoPlayMuted: boolean;
  onErrorChange?: (failed: boolean) => void;
}) {
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [muted, setMuted] = useState(autoPlayMuted);
  const [volume, setVolume] = useState(autoPlayMuted ? 0 : DEFAULT_VOLUME);
  const lastVolumeRef = useRef(DEFAULT_VOLUME);
  const [rate, setRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [peek, setPeek] = useState<PeekPoint | null>(null);

  useEffect(() => {
    onErrorChange?.(failed);
  }, [failed, onErrorChange]);

  const markFailed = useCallback(() => {
    videoRef.current?.pause();
    setFailed(true);
    setReady(false);
    setPlaying(false);
    setBuffering(false);
  }, [videoRef]);

  useVideoLifecycle(rootRef, stageRef, videoRef, { src, autoPlayMuted, onFullscreenChange: setIsFullscreen });

  const syncBuffer = useCallback((v: HTMLVideoElement) => {
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    setBufferedPct(bufferedPercent(readBufferedRanges(v.buffered), v.currentTime, dur));
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || failed || !ready) return;
    setPeek(null);
    if (v.paused || v.ended) {
      if (v.ended) v.currentTime = 0;
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [videoRef, failed, ready]);

  const seekTo = useCallback(
    (seconds: number) => {
      const v = videoRef.current;
      if (!v || failed) return;
      const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duration;
      const clamped = Math.min(max, Math.max(0, seconds));
      v.currentTime = clamped;
      setCurrentTime(clamped);
      syncBuffer(v);
    },
    [videoRef, duration, failed, syncBuffer],
  );

  const setVolumePct = useCallback(
    (pct: number) => {
      const v = videoRef.current;
      const clamped = Math.min(100, Math.max(0, Math.round(pct)));
      if (clamped > 0) lastVolumeRef.current = clamped;
      setVolume(clamped);
      setMuted(clamped === 0);
      if (v) {
        v.volume = clamped / 100;
        v.muted = clamped === 0;
      }
    },
    [videoRef],
  );

  const toggleMute = useCallback(() => {
    setVolumePct(muted || volume === 0 ? lastVolumeRef.current || DEFAULT_VOLUME : 0);
  }, [muted, volume, setVolumePct]);

  const cycleSpeed = useCallback(() => {
    setRate((prev) => {
      const next = nextPlaybackRate(prev);
      if (videoRef.current) videoRef.current.playbackRate = next;
      return next;
    });
  }, [videoRef]);

  const toggleFullscreen = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void el.requestFullscreen?.().catch(() => {});
  }, [rootRef]);

  useVideoShortcuts({ rootRef, videoRef, ready, failed, currentTime, togglePlay, seekTo });

  return {
    ready,
    setReady,
    playing,
    setPlaying,
    buffering,
    setBuffering,
    failed,
    duration,
    setDuration,
    currentTime,
    setCurrentTime,
    bufferedPct,
    muted,
    volume,
    rate,
    isFullscreen,
    peek,
    setPeek,
    markFailed,
    syncBuffer,
    togglePlay,
    seekTo,
    setVolumePct,
    toggleMute,
    cycleSpeed,
    toggleFullscreen,
  };
}

function useVideoLifecycle(
  rootRef: RefObject<HTMLDivElement | null>,
  stageRef: RefObject<HTMLDivElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
  options: { src: string; autoPlayMuted: boolean; onFullscreenChange: (fs: boolean) => void },
) {
  const { src, autoPlayMuted, onFullscreenChange } = options;

  // Keep initial focus on the video stage (never on an action button) so Space plays/pauses and
  // Left/Right step between items until the user focuses the video frame or seek bar (#890).
  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, [stageRef, src]);

  // Configure initial volume/mute, optional muted autoplay, and guarantee clean release on unmount/switch.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    // Cleanup strips `src` when hidden by <Activity> or re-run by StrictMode; restore it when resuming.
    if (v.getAttribute("src") !== src) {
      v.setAttribute("src", src);
      v.load();
    }
    v.muted = autoPlayMuted;
    v.volume = autoPlayMuted ? 0 : DEFAULT_VOLUME / 100;
    v.playbackRate = 1;
    if (autoPlayMuted) void v.play().catch(() => {});
    return () => {
      v.pause();
      v.removeAttribute("src");
      v.load();
    };
  }, [videoRef, src, autoPlayMuted]);

  useEffect(() => {
    const onFs = () => onFullscreenChange(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [rootRef, onFullscreenChange]);
}

function isMediaShortcutIgnored(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey;
}

/** Keyboard shortcuts per design/js/pages/media.js:
 *  - Escape exits fullscreen before closing the dialog
 *  - Space plays/pauses (unless focus is on a button)
 *  - Left/Right seek ±5s ONLY when focus is on the video frame or seek slider (otherwise let the
 *    parent viewer / file dialog step between items, and let the volume slider keep its own arrows). */
function useVideoShortcuts({
  rootRef,
  videoRef,
  ready,
  failed,
  currentTime,
  togglePlay,
  seekTo,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  ready: boolean;
  failed: boolean;
  currentTime: number;
  togglePlay: () => void;
  seekTo: (seconds: number) => void;
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isMediaShortcutIgnored(e)) return;
      if (e.key === "Escape" && document.fullscreenElement === rootRef.current) {
        e.preventDefault();
        void document.exitFullscreen().catch(() => {});
        return;
      }
      if (!ready || failed) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest("input:not([type='range']), textarea, select")) return;
      if (e.key === " " && !target?.closest("button")) {
        e.preventDefault();
        if (!e.repeat) togglePlay();
        return;
      }
      const isSeekKey = e.key === "ArrowLeft" || e.key === "ArrowRight";
      if (!isSeekKey || target?.matches(".media-volume input") || !target?.matches(".media-frame, .media-seek input")) {
        return;
      }
      e.preventDefault();
      seekTo((videoRef.current?.currentTime ?? currentTime) + (e.key === "ArrowLeft" ? -5 : 5));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rootRef, videoRef, ready, failed, togglePlay, seekTo, currentTime]);
}

function VideoUnsupported({ openLabel, onOpenExternal }: { openLabel?: string; onOpenExternal?: () => void }) {
  const { t } = useTranslation("app");
  return (
    <div className="media-error" role="alert">
      <Icon name="video" size="large" />
      <h3>{t("viewer.videoUnsupportedTitle")}</h3>
      <p>{t("viewer.videoUnsupportedBody")}</p>
      {onOpenExternal && (
        <button type="button" className="btn" onClick={onOpenExternal}>
          <Icon name="external" />
          {openLabel ?? t("viewer.openPlayer")}
        </button>
      )}
    </div>
  );
}

function VideoFrame({
  videoRef,
  src,
  name,
  ready,
  failed,
  onTogglePlay,
  onToggleFullscreen,
  onMarkFailed,
  onSyncBuffer,
  onDuration,
  onCurrentTime,
  onReady,
  onPlaying,
  onBuffering,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  src: string;
  name: string;
  ready: boolean;
  failed: boolean;
  onTogglePlay: () => void;
  onToggleFullscreen: () => void;
  onMarkFailed: () => void;
  onSyncBuffer: (v: HTMLVideoElement) => void;
  onDuration: (d: number) => void;
  onCurrentTime: (time: number) => void;
  onReady: (r: boolean) => void;
  onPlaying: (p: boolean) => void;
  onBuffering: (b: boolean) => void;
}) {
  const { t } = useTranslation("app");
  const acceptMetadata = (v: HTMLVideoElement, markReady: boolean) => {
    // Audio-only decode of an unsupported video codec (e.g. HEVC .mov without codec pack).
    if (v.videoWidth === 0 && v.videoHeight === 0) {
      onMarkFailed();
      return;
    }
    if (markReady) {
      onReady(true);
      onBuffering(false);
    } else {
      onCurrentTime(v.currentTime);
    }
    if (Number.isFinite(v.duration)) onDuration(v.duration);
    onSyncBuffer(v);
  };
  const stopPlaying = () => {
    onPlaying(false);
    onBuffering(false);
  };
  return (
    <video
      ref={videoRef}
      className="media-frame"
      src={src}
      preload="auto"
      playsInline
      tabIndex={0}
      aria-label={t("viewer.videoFrameLabel", { name })}
      style={ready ? undefined : { visibility: "hidden" }}
      onClick={(e) => {
        e.stopPropagation();
        onTogglePlay();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onToggleFullscreen();
      }}
      onLoadedMetadata={(e) => acceptMetadata(e.currentTarget, false)}
      onLoadedData={(e) => acceptMetadata(e.currentTarget, true)}
      onCanPlay={() => {
        if (!failed) {
          onReady(true);
          onBuffering(false);
        }
      }}
      onPlay={() => onPlaying(true)}
      onPlaying={() => {
        onPlaying(true);
        onBuffering(false);
        onReady(true);
      }}
      onPause={stopPlaying}
      onEnded={stopPlaying}
      onWaiting={() => {
        if (ready && !failed) onBuffering(true);
      }}
      onSeeking={() => {
        if (ready && !failed) onBuffering(true);
      }}
      onSeeked={() => onBuffering(false)}
      onTimeUpdate={(e) => {
        const v = e.currentTarget;
        onCurrentTime(v.currentTime);
        onSyncBuffer(v);
      }}
      onProgress={(e) => onSyncBuffer(e.currentTarget)}
      onError={onMarkFailed}
    />
  );
}

function VideoControls({
  playing,
  currentTime,
  duration,
  bufferedPct,
  muted,
  volume,
  rate,
  isFullscreen,
  peek,
  onTogglePlay,
  onSeek,
  onPeekChange,
  onToggleMute,
  onVolumeChange,
  onCycleSpeed,
  onToggleFullscreen,
}: {
  playing: boolean;
  currentTime: number;
  duration: number;
  bufferedPct: number;
  muted: boolean;
  volume: number;
  rate: number;
  isFullscreen: boolean;
  peek: PeekPoint | null;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onPeekChange: (peek: PeekPoint | null) => void;
  onToggleMute: () => void;
  onVolumeChange: (pct: number) => void;
  onCycleSpeed: () => void;
  onToggleFullscreen: () => void;
}) {
  const { t } = useTranslation("app");
  const playedPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const playLabel = playing ? t("viewer.pause") : t("viewer.play");
  const muteLabel = muted || volume === 0 ? t("viewer.unmute") : t("viewer.mute");
  const fullLabel = isFullscreen ? t("viewer.exitFullscreen") : t("viewer.fullscreen");
  const onSeekPointerMove = (e: ReactPointerEvent<HTMLInputElement>) => {
    if (!duration) return;
    const rail = e.currentTarget;
    const rect = rail.getBoundingClientRect();
    const thumb = parseFloat(getComputedStyle(rail).getPropertyValue("--media-thumb")) || 12;
    const span = Math.max(1, rect.width - thumb);
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left - thumb / 2) / span));
    onPeekChange({ pct: ratio * 100, time: ratio * duration });
  };

  return (
    <div className="viewer-tools media-controls" role="group" aria-label={t("viewer.playbackControls")}>
      <button type="button" className="tool" aria-label={playLabel} {...tip(playLabel)} onClick={onTogglePlay}>
        <Icon name={playing ? "pause" : "play"} size="control" />
      </button>
      <span className="line media-time">
        <span className="media-elapsed">{formatMediaClock(currentTime)}</span>
        <span className="media-duration">/ {formatMediaClock(duration)}</span>
      </span>
      <div
        className="media-slider media-seek"
        style={{ "--played": `${playedPct}%`, "--buffered": `${bufferedPct}%` } as CSSProperties}
      >
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={currentTime}
          aria-label={t("viewer.seek")}
          aria-valuetext={formatMediaClock(currentTime)}
          onChange={(e) => onSeek(e.currentTarget.valueAsNumber)}
          onPointerMove={onSeekPointerMove}
          onPointerLeave={() => onPeekChange(null)}
        />
        <span
          className="media-peek"
          aria-hidden="true"
          style={{ "--peek": `${peek?.pct ?? 0}%` } as CSSProperties}
          hidden={!peek}
        >
          {peek ? formatMediaClock(peek.time) : ""}
        </span>
      </div>
      <button type="button" className="tool" aria-label={muteLabel} {...tip(muteLabel)} onClick={onToggleMute}>
        <Icon name={muted || volume === 0 ? "volumeOff" : "volume"} size="control" />
      </button>
      <div className="media-slider media-volume" style={{ "--played": `${muted ? 0 : volume}%` } as CSSProperties}>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={muted ? 0 : volume}
          aria-label={t("viewer.volume")}
          onChange={(e) => onVolumeChange(e.currentTarget.valueAsNumber)}
        />
      </div>
      <button
        type="button"
        className="viewer-zoom media-speed"
        aria-label={t("viewer.speed")}
        {...tip(t("viewer.speed"))}
        onClick={onCycleSpeed}
      >
        {rate}×
      </button>
      <button type="button" className="tool" aria-label={fullLabel} {...tip(fullLabel)} onClick={onToggleFullscreen}>
        <Icon name={isFullscreen ? "contract" : "expand"} size="control" />
      </button>
    </div>
  );
}
