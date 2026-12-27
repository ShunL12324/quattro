import { describe, expect, it } from "vitest";

import type { Message } from "../../lib/api";
import {
  bufferedPercent,
  chatAttachmentKey,
  chatInlineKey,
  collectGroupMedia,
  formatMediaClock,
  nextPlaybackRate,
} from "./chatMedia";

const api = {
  attachmentUrl: (g: number, p: string) => `http://local/api/groups/${g}/attachments?path=${encodeURIComponent(p)}`,
  attachmentNamed: (g: number, n: string) => `http://local/api/groups/${g}/attachments?name=${encodeURIComponent(n)}`,
};

const msg = (id: number, over: Partial<Message> = {}): Message => ({
  id,
  group_id: 1,
  sender: "mira",
  text: "",
  mentions: [],
  kind: "chat",
  reply_to: null,
  attachments: [],
  created_at: "2026-12-20T12:00:00Z",
  ...over,
});

describe("collectGroupMedia", () => {
  it("collects inline images/videos and attachment images/videos in chronological order", () => {
    const messages: Message[] = [
      msg(1, { sender: "system", kind: "system", text: "![ignored](attachment:sys.png)", attachments: ["sys.mp4"] }),
      msg(2, {
        sender: "iris",
        text: "Preview ![frame](attachment:20261220-120000000-frame.png) and `![code](attachment:fake.png)`",
        attachments: ["/proj/a.png", "/proj/notes.pdf", "/proj/intro.mp4"],
        created_at: "2026-12-20T12:01:00Z",
      }),
      msg(3, {
        sender: "boss",
        text: "See [clip](attachment:20261220-120200000-clip.webm) and [doc](attachment:20261220-120200000-doc.pdf)",
        attachments: ["/proj/raw.mov"],
        created_at: "2026-12-20T12:02:00Z",
      }),
      msg(4, {
        sender: "iris",
        kind: "aside",
        text: "![aside](attachment:aside.png)",
        attachments: ["/proj/aside.mp4"],
        created_at: "2026-12-20T12:03:00Z",
      }),
      msg(5, {
        sender: "lead",
        kind: "ask",
        text: "Approve ![mock](attachment:20261220-120400000-mock.png)",
        created_at: "2026-12-20T12:04:00Z",
      }),
    ];

    const media = collectGroupMedia(messages, api, 1, "/proj");
    expect(media.map((x) => ({ key: x.key, kind: x.kind, name: x.name, sender: x.sender }))).toEqual([
      { key: chatInlineKey(2, "20261220-120000000-frame.png"), kind: "image", name: "frame", sender: "iris" },
      { key: chatAttachmentKey(2, "/proj/a.png"), kind: "image", name: "a.png", sender: "iris" },
      { key: chatAttachmentKey(2, "/proj/intro.mp4"), kind: "video", name: "intro.mp4", sender: "iris" },
      { key: chatInlineKey(3, "20261220-120200000-clip.webm"), kind: "video", name: "clip", sender: "boss" },
      { key: chatAttachmentKey(3, "/proj/raw.mov"), kind: "video", name: "raw.mov", sender: "boss" },
      { key: chatInlineKey(5, "20261220-120400000-mock.png"), kind: "image", name: "mock", sender: "lead" },
    ]);
  });
});

describe("media clock, buffer, and speed helpers", () => {
  it("formats seconds cleanly", () => {
    expect(formatMediaClock(0)).toBe("0:00");
    expect(formatMediaClock(68)).toBe("1:08");
    expect(formatMediaClock(3665)).toBe("1:01:05");
    expect(formatMediaClock(Number.NaN)).toBe("0:00");
    expect(formatMediaClock(-5)).toBe("0:00");
  });

  it("computes buffered percentage covering currentTime", () => {
    expect(bufferedPercent([], 10, 100)).toBe(0);
    expect(bufferedPercent([{ start: 0, end: 40 }], 10, 100)).toBe(40);
    expect(
      bufferedPercent(
        [
          { start: 0, end: 20 },
          { start: 30, end: 75 },
        ],
        35,
        100,
      ),
    ).toBe(75);
  });

  it("cycles playback rates in design order", () => {
    expect(nextPlaybackRate(1)).toBe(1.25);
    expect(nextPlaybackRate(2)).toBe(0.5);
    expect(nextPlaybackRate(0.5)).toBe(1);
  });
});
