// A question of a thread, answered where it is asked: in a card over the space.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Message } from "../../lib/api";
import { ChatGroup, useStore, useTeam } from "../../lib/store";
import { pushLayer } from "../../ui/dialogLayers";
import { Decision } from "../chat/Decision";

export function Question({
  thread,
  at,
  band,
  onClose,
  onAnswered,
}: {
  thread: number;
  /** Where on the page its words are: the question opens under them. */
  at: { x: number; y: number };
  band: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onAnswered: (name: string) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const api = useStore((s) => s.api);
  const known = useStore((s) => s.asks[thread]?.[0]);
  const [read, setRead] = useState<Message>();
  const missing = !known;
  useEffect(() => {
    if (!missing) return;
    let live = true;
    void api?.asks(thread).then(
      (list) => live && setRead(list[0]),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, thread, missing]);
  const m = known ?? read;
  const team = useTeam(thread);
  const names = useMemo(() => new Set(team.map((x) => x.name)), [team]);

  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  const drawn = m?.id;
  useLayoutEffect(() => {
    const el = card.current;
    if (drawn === undefined || !el) return;
    // under its words, and whole
    const column = band.current!.closest(".panel")!.getBoundingClientRect();
    const [w, h] = [el.offsetWidth, el.offsetHeight];
    const top = band.current!.getBoundingClientRect().top;
    const x = Math.max(12, Math.min(column.width - w - 12, at.x - column.left - 12));
    const y = Math.max(8, Math.min(at.y + 8, column.bottom - h - 12) - top);
    el.style.translate = `${x}px ${y}px`;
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
      document.removeEventListener("pointerdown", outside);
      if (el.contains(document.activeElement) && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [drawn, band, at]);
  if (!m) return null;
  return (
    <div ref={card} className="band-card">
      <ChatGroup value={thread}>
        <Decision m={m} groupId={thread} waiting names={names} heading="h2" onAnswered={() => onAnswered(m.sender)} />
      </ChatGroup>
    </div>
  );
}
