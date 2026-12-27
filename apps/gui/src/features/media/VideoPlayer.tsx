// In-app video player (design/css/media.css, design/js/pages/media.js):
// shared by the full-window darkroom viewer (ImageViewer.tsx) and the 文件 preview modal
// (.viewer--inline in FilesTab.tsx). Drives all controls from real HTMLVideoElement events,
// supports Range seeking, hover time peek, volume/mute, speed cycle, fullscreen, and
// unsupported-codec fallback with "open in system player".
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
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
  const [peek, setPeek] = useState<{ pct: number; time: number } | null>(null);

  useEffect(() => {
    onErrorChange?.(failed);
  }, [failed, onErrorChange]);

  const markFailed = useCallback(() => {
    const v = videoRef.current;
    if (v) v.pause();
    setFailed(true);
    setReady(false);
    setPlaying(false);
    setBuffering(false);
  }, []);

  // Keep initial focus on the video stage (never on an action button) so Space plays/pauses and
  // Left/Right step between items until the user focuses the video frame or seek bar (#890).
  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, [src]);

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
    if (autoPlayMuted) {
      void v.play().catch(() => {});
    }
    return () => {
      v.pause();
      v.removeAttribute("src");
      v.load();
    };
  }, [src, autoPlayMuted]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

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
  }, [failed, ready]);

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
    [duration, failed, syncBuffer],
  );

  const setVolumePct = useCallback((pct: number) => {
    const v = videoRef.current;
    const clamped = Math.min(100, Math.max(0, Math.round(pct)));
    if (clamped > 0) lastVolumeRef.current = clamped;
    setVolume(clamped);
    setMuted(clamped === 0);
    if (v) {
      v.volume = clamped / 100;
      v.muted = clamped === 0;
    }
  }, []);

  const toggleMute = useCallback(() => {
    if (muted || volume === 0) setVolumePct(lastVolumeRef.current || DEFAULT_VOLUME);
    else setVolumePct(0);
  }, [muted, volume, setVolumePct]);

  const cycleSpeed = useCallback(() => {
    setRate((prev) => {
      const next = nextPlaybackRate(prev);
      if (videoRef.current) videoRef.current.playbackRate = next;
      return next;
    });
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void el.requestFullscreen?.().catch(() => {});
  }, []);

  // Keyboard shortcuts per design/js/pages/media.js:
  // - Escape exits fullscreen before closing the dialog
  // - Space plays/pauses (unless focus is on a button)
  // - Left/Right seek ±5s ONLY when focus is on the video frame or seek slider (otherwise let the
  //   parent viewer / file dialog step between items, and let the volume slider keep its own arrows).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "Escape" && document.fullscreenElement === rootRef.current) {
        e.preventDefault();
        void document.exitFullscreen().catch(() => {});
        return;
      }
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest("input:not([type='range']), textarea, select")) return;
      if (e.key === " " && !target?.closest("button") && ready && !failed) {
        e.preventDefault();
        if (!e.repeat) togglePlay();
        return;
      }
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && ready && !failed) {
        if (target?.matches(".media-volume input")) return;
        if (target?.matches(".media-frame, .media-seek input")) {
          e.preventDefault();
          seekTo((videoRef.current?.currentTime ?? currentTime) + (e.key === "ArrowLeft" ? -5 : 5));
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ready, failed, togglePlay, seekTo, currentTime]);

  const onSeekPointerMove = (e: ReactPointerEvent<HTMLInputElement>) => {
    if (!duration) return;
    const rail = e.currentTarget;
    const rect = rail.getBoundingClientRect();
    const thumb = parseFloat(getComputedStyle(rail).getPropertyValue("--media-thumb")) || 12;
    const span = Math.max(1, rect.width - thumb);
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left - thumb / 2) / span));
    setPeek({ pct: ratio * 100, time: ratio * duration });
  };

  const playedPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const playLabel = playing ? t("viewer.pause") : t("viewer.play");
  const muteLabel = muted || volume === 0 ? t("viewer.unmute") : t("viewer.mute");
  const fullLabel = isFullscreen ? t("viewer.exitFullscreen") : t("viewer.fullscreen");
  const fallbackOpenLabel = openLabel ?? t("viewer.openPlayer");

  return (
    <div ref={rootRef} className={`viewer viewer--video${inline ? " viewer--inline" : ""}`}>
      {!inline && header}
      {/* eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- clicking the backdrop closes the lightbox; keyboard users close via Escape */}
      <div
        ref={stageRef}
        tabIndex={-1}
        className="viewer-stage"
        onClick={(e) => {
          if (!inline && onClose && e.target === e.currentTarget && !isFullscreen) onClose();
        }}
      >
        {failed ? (
          <div className="media-error" role="alert">
            <Icon name="video" size={36} />
            <h3>{t("viewer.videoUnsupportedTitle")}</h3>
            <p>{t("viewer.videoUnsupportedBody")}</p>
            {onOpenExternal && (
              <button type="button" className="btn" onClick={onOpenExternal}>
                <Icon name="external" size={16} />
                {fallbackOpenLabel}
              </button>
            )}
          </div>
        ) : (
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
              togglePlay();
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              toggleFullscreen();
            }}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              // Audio-only decode of an unsupported video codec (e.g. HEVC .mov without codec pack).
              if (v.videoWidth === 0 && v.videoHeight === 0) {
                markFailed();
                return;
              }
              if (Number.isFinite(v.duration)) setDuration(v.duration);
              setCurrentTime(v.currentTime);
              syncBuffer(v);
            }}
            onLoadedData={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth === 0 && v.videoHeight === 0) {
                markFailed();
                return;
              }
              setReady(true);
              setBuffering(false);
              if (Number.isFinite(v.duration)) setDuration(v.duration);
              syncBuffer(v);
            }}
            onCanPlay={() => {
              if (!failed) {
                setReady(true);
                setBuffering(false);
              }
            }}
            onPlay={() => setPlaying(true)}
            onPlaying={() => {
              setPlaying(true);
              setBuffering(false);
              setReady(true);
            }}
            onPause={() => {
              setPlaying(false);
              setBuffering(false);
            }}
            onEnded={() => {
              setPlaying(false);
              setBuffering(false);
            }}
            onWaiting={() => {
              if (ready && !failed) setBuffering(true);
            }}
            onSeeking={() => {
              if (ready && !failed) setBuffering(true);
            }}
            onSeeked={() => setBuffering(false)}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              setCurrentTime(v.currentTime);
              syncBuffer(v);
            }}
            onProgress={(e) => syncBuffer(e.currentTarget)}
            onError={markFailed}
          />
        )}
        {!failed && (!ready || buffering) && (
          <div className="media-status" role="status">
            <Icon name="loading" size={18} />
            {!ready ? t("viewer.loadingVideo") : t("viewer.buffering")}
          </div>
        )}
        {!inline && stageOverlay}
      </div>
      {!failed && ready && (
        <div className="viewer-tools media-controls" role="group" aria-label={t("viewer.playbackControls")}>
          <button type="button" className="tool" aria-label={playLabel} {...tip(playLabel)} onClick={togglePlay}>
            <Icon name={playing ? "pause" : "play"} size={18} />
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
              onChange={(e) => seekTo(e.currentTarget.valueAsNumber)}
              onPointerMove={onSeekPointerMove}
              onPointerLeave={() => setPeek(null)}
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
          <button type="button" className="tool" aria-label={muteLabel} {...tip(muteLabel)} onClick={toggleMute}>
            <Icon name={muted || volume === 0 ? "volumeOff" : "volume"} size={18} />
          </button>
          <div className="media-slider media-volume" style={{ "--played": `${muted ? 0 : volume}%` } as CSSProperties}>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={muted ? 0 : volume}
              aria-label={t("viewer.volume")}
              onChange={(e) => setVolumePct(e.currentTarget.valueAsNumber)}
            />
          </div>
          <button
            type="button"
            className="viewer-zoom media-speed"
            aria-label={t("viewer.speed")}
            {...tip(t("viewer.speed"))}
            onClick={cycleSpeed}
          >
            {rate}×
          </button>
          <button type="button" className="tool" aria-label={fullLabel} {...tip(fullLabel)} onClick={toggleFullscreen}>
            <Icon name={isFullscreen ? "contract" : "expand"} size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
