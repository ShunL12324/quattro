// A question of a thread, answered where it is asked: in a scrolling popover portaled above clipped panes.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { Message } from "../../lib/api";
import { ChatGroup, getState, useStore, useTeam } from "../../lib/store";
import { currentAskVersion } from "../../lib/store/tasks";
import { pushLayer } from "../../ui/dialogLayers";
import { Decision } from "../chat/Decision";

function positionCard(el: HTMLDivElement, band: HTMLElement | null, at: { x: number; y: number }) {
  const panel = band?.closest(".panel")?.getBoundingClientRect();
  const vw = window.innerWidth || panel?.right || 1024;
  const vh = window.innerHeight || panel?.bottom || 768;
  const col =
    panel && panel.width > 0 && panel.height > 0
      ? panel
      : { left: 0, right: vw, top: 0, bottom: vh, width: vw, height: vh };
  const left = Math.max(0, col.left);
  const right = Math.min(vw, col.right);
  const top = Math.max(0, col.top);
  const bottom = Math.min(vh, col.bottom);
  const availW = Math.max(200, Math.floor(right - left - 24));
  const availH = Math.max(160, Math.floor(bottom - top - 20));
  el.style.maxWidth = `${Math.min(400, availW)}px`;
  el.style.maxHeight = `${availH}px`;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const x = Math.max(left + 12, Math.min(right - w - 12, at.x - 12));
  const y = Math.max(top + 8, Math.min(at.y + 8, bottom - h - 12));
  el.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
}

export function Question({
  thread,
  askId,
  at,
  band,
  onClose,
  onAnswered,
}: {
  thread: number;
  /** Exact decision message ID when opened from a task card/detail; omitted for overview first-pending. */
  askId?: number;
  /** Where on the page its words are: the question opens under them. */
  at: { x: number; y: number };
  band: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onAnswered: (name: string) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  const api = useStore((s) => s.api);
  const storeList = useStore((s) => s.asks[thread]);
  const [lockedId, setLockedId] = useState<number | undefined>(() => askId ?? storeList?.[0]?.id);
  const targetId = askId ?? lockedId;
  const known =
    storeList === undefined
      ? undefined
      : targetId !== undefined
        ? storeList.find((x) => x.id === targetId)
        : storeList[0];

  const [read, setRead] = useState<Message | null>(null);
  const needFetch = storeList === undefined;
  useEffect(() => {
    if (!needFetch) return;
    let live = true;
    const seq = currentAskVersion(thread);
    void api?.asks(thread).then(
      (list) => {
        if (!live) return;
        // Re-check store and ask version synchronously so a late response never reopens a decision that resolved in flight.
        if (getState().asks[thread] !== undefined || currentAskVersion(thread) !== seq) return;
        const match = askId !== undefined ? list.find((x) => x.id === askId) : list[0];
        if (match) {
          setRead(match);
          setLockedId((prev) => prev ?? match.id);
        } else {
          close.current();
        }
      },
      () => {
        if (live) close.current();
      },
    );
    return () => {
      live = false;
    };
  }, [api, thread, askId, needFetch]);

  // Once the store has loaded `s.asks[thread]`, never fall back to a stale local `read` copy.
  const m = storeList !== undefined ? known : (read ?? undefined);
  if (m && lockedId === undefined) setLockedId(m.id);

  useEffect(() => {
    if (storeList !== undefined && !known) close.current();
  }, [storeList, known]);

  const team = useTeam(thread);
  const names = useMemo(() => new Set(team.map((x) => x.name)), [team]);
  const drawn = m?.id;

  useLayoutEffect(() => {
    const el = card.current;
    if (drawn === undefined || !el) return;
    const place = () => positionCard(el, band.current, at);
    place();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    ro?.observe(el);
    window.addEventListener("resize", place);
    const before = document.activeElement as HTMLElement | null;
    el.querySelector<HTMLElement>("input, button, textarea")?.focus({ preventScroll: true });
    const off = pushLayer({ el, page: true, close: () => close.current() });
    const outside = (e: globalThis.PointerEvent) => {
      if (
        e.target instanceof Element &&
        !e.target.closest(".band-card, .band-asks, .space-names button, [data-flat-ask]")
      )
        close.current();
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      off();
      ro?.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      if (el.contains(document.activeElement) && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [drawn, band, at]);

  if (!m) return null;
  return createPortal(
    <div ref={card} className="band-card" data-ask-id={m.id}>
      <ChatGroup value={thread}>
        <Decision m={m} groupId={thread} waiting names={names} heading="h2" onAnswered={() => onAnswered(m.sender)} />
      </ChatGroup>
    </div>,
    document.body,
  );
}
