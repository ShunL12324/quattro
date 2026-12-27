// Group-wide chat media gallery helpers and video playback formatting (#card-872).
import { createContext } from "react";

import { type Api, inTauri, isRemote, type Message } from "../../lib/api";
import { isImageFile, isVideoFile } from "../../lib/fileKind";
import { fileName } from "../../lib/format";
import { collectsChatMedia } from "../../lib/model/messages";
import { openDownload, openLocal } from "../../lib/reveal";
import type { ViewerImage } from "../../lib/store";

/** Message id currently being rendered inside MarkdownBody, so inline images/videos know their gallery key. */
export const ChatMessageContext = createContext<number | null>(null);

/** Strip the leading `YYYYMMDD-HHMMSSmmm-` timestamp from a stored attachment filename. */
export const shownAttachmentName = (name: string) => name.replace(/^\d{8}-\d{9}-/, "");

export const chatAttachmentKey = (messageId: number, path: string) => `${messageId}:att:${path}`;
export const chatInlineKey = (messageId: number, storedName: string) => `${messageId}:inline:${storedName}`;
export const chatUrlKey = (messageId: number, url: string) => `${messageId}:url:${url}`;

const VIDEO_RATES = [1, 1.25, 1.5, 2, 0.5] as const;

export function nextPlaybackRate(current: number): number {
  const i = VIDEO_RATES.indexOf(current as (typeof VIDEO_RATES)[number]);
  return VIDEO_RATES[(i + 1) % VIDEO_RATES.length];
}

/** Format media seconds as `m:ss` (or `h:mm:ss` when >= 1 hour). */
export function formatMediaClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Percentage of the timeline buffered ahead of `currentTime`. */
export function bufferedPercent(
  ranges: { start: number; end: number }[],
  currentTime: number,
  duration: number,
): number {
  if (!Number.isFinite(duration) || duration <= 0 || !ranges.length) return 0;
  let end = 0;
  for (const r of ranges) {
    if (r.start <= currentTime + 0.5 && r.end > end) end = r.end;
  }
  if (end === 0) end = ranges[ranges.length - 1].end;
  return Math.min(100, Math.max(0, (end / duration) * 100));
}

export function readBufferedRanges(buf: TimeRanges | undefined): { start: number; end: number }[] {
  if (!buf) return [];
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i < buf.length; i++) out.push({ start: buf.start(i), end: buf.end(i) });
  return out;
}

const CODE_SPLIT = /(```[\s\S]*?```|`[^`\n]*`)/g;
const INLINE_MEDIA_RE = /(!?)\[([^\]]*)\]\(([^)\s]+)\)/g;

interface CollectContext {
  api: Pick<Api, "attachmentUrl" | "attachmentNamed">;
  groupId: number;
  remote: boolean;
  baseDir: string;
  push: (item: ViewerImage) => void;
}

/** Collect all images and videos from a group's loaded chat messages in chronological order
 *  (oldest first; within each message: inline media in text order, then image attachments, then video attachments). */
export function collectGroupMedia(
  messages: readonly Message[],
  api: Pick<Api, "attachmentUrl" | "attachmentNamed">,
  groupId: number,
  cwd: string,
): ViewerImage[] {
  const out: ViewerImage[] = [];
  const seen = new Set<string>();
  const ctx: CollectContext = {
    api,
    groupId,
    remote: isRemote(groupId),
    baseDir: cwd.replace(/[\\/]+$/, ""),
    push: (item) => {
      const k = item.key ?? item.src;
      if (seen.has(k)) return;
      seen.add(k);
      out.push(item);
    },
  };

  for (const m of messages) {
    if (!collectsChatMedia(m)) continue;
    if (m.text) collectInlineMedia(m, ctx);
    collectAttachmentMedia(m, ctx);
  }

  return out;
}

function collectInlineMedia(m: Message, ctx: CollectContext) {
  const parts = m.text.split(CODE_SPLIT);
  for (let i = 0; i < parts.length; i += 2) {
    INLINE_MEDIA_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = INLINE_MEDIA_RE.exec(parts[i]))) {
      const item = inlineMatchItem(match, m, ctx);
      if (item) ctx.push(item);
    }
  }
}

function inlineMatchItem(match: RegExpExecArray, m: Message, ctx: CollectContext): ViewerImage | null {
  const [, bang, label, url] = match;
  if (url.startsWith("attachment:")) {
    const stored = url.slice(11);
    const video = isVideoFile(stored);
    if (!bang && !video) return null;
    const src = ctx.api.attachmentNamed(ctx.groupId, stored);
    const localPath = `${ctx.baseDir}/.quattro/attachments/${stored}`;
    return {
      key: chatInlineKey(m.id, stored),
      src,
      name: label.trim() || shownAttachmentName(stored),
      kind: video ? "video" : "image",
      sender: m.sender,
      createdAt: m.created_at,
      open: () => {
        if (!inTauri || ctx.remote) void openDownload(src, shownAttachmentName(stored));
        else void openLocal(localPath);
      },
    };
  }
  if (bang && /^https?:\/\//i.test(url)) {
    return {
      key: chatUrlKey(m.id, url),
      src: url,
      name: label.trim() || url,
      kind: "image",
      sender: m.sender,
      createdAt: m.created_at,
    };
  }
  return null;
}

function collectAttachmentMedia(m: Message, ctx: CollectContext) {
  const images = m.attachments.filter(isImageFile);
  const videos = m.attachments.filter(isVideoFile);
  for (const p of [...images, ...videos]) {
    const video = isVideoFile(p);
    const src = ctx.api.attachmentUrl(ctx.groupId, p);
    const name = fileName(p);
    ctx.push({
      key: chatAttachmentKey(m.id, p),
      src,
      name,
      kind: video ? "video" : "image",
      sender: m.sender,
      createdAt: m.created_at,
      open: () => {
        if (!inTauri || ctx.remote) void openDownload(src, name);
        else void openLocal(p);
      },
    });
  }
}
