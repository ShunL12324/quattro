// Segmented control with a liquid two-spring thumb.
import { animate } from "motion";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

// The thumb's two edges are separate springs: the edge in the direction of travel
// leads (stiff), the other follows (soft) — a liquid slide with no bounce.
const LEAD = { type: "spring", stiffness: 620, damping: 44 } as const;

const TRAIL = { type: "spring", stiffness: 260, damping: 30 } as const;

export interface SegOption<T extends string> {
  value: T;
  label: ReactNode;
}

export function Seg<T extends string>({
  options,
  value,
  onChange,
  fill = false,
  small = false,
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (v: T) => void;
  fill?: boolean;
  small?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const edges = useRef({ l: 0, r: 0 });
  const target = useRef({ l: 0, r: 0 });
  const runs = useRef<{ stop: () => void }[]>([]);

  const valueRef = useRef(value);
  useLayoutEffect(() => {
    valueRef.current = value;
  });
  const place = (spring: boolean) => {
    const btn = root.current?.querySelector<HTMLButtonElement>(`button[data-v="${CSS.escape(valueRef.current)}"]`);
    if (thumb.current) thumb.current.style.opacity = btn ? "" : "0";
    if (!btn || !thumb.current) return;
    const l2 = btn.offsetLeft,
      r2 = l2 + btn.offsetWidth;
    target.current = { l: l2, r: r2 };
    const paint = () => {
      thumb.current!.style.transform = `translateX(${edges.current.l - 3}px)`;
      thumb.current!.style.width = `${edges.current.r - edges.current.l}px`;
      // until the thumb has a size, the selected button draws its own background (CSS)
      root.current?.toggleAttribute("data-placed", edges.current.r > edges.current.l);
    };
    runs.current.forEach((r) => r.stop());
    runs.current = [];
    const e = edges.current;
    if (!spring || !(e.r > e.l)) {
      e.l = l2;
      e.r = r2;
      return paint();
    }
    const right = l2 > e.l;
    runs.current = [
      animate(e.l, l2, {
        ...(right ? TRAIL : LEAD),
        onUpdate: (v) => {
          e.l = v;
          paint();
        },
      }),
      animate(e.r, r2, {
        ...(right ? LEAD : TRAIL),
        onUpdate: (v) => {
          e.r = v;
          paint();
        },
      }),
    ];
  };
  const first = useRef(true);
  const prevValue = useRef(value);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      prevValue.current = value;
      place(false);
      return;
    }
    if (prevValue.current !== value) {
      prevValue.current = value;
      place(true);
      return;
    }
    const btn = root.current?.querySelector<HTMLButtonElement>(`button[data-v="${CSS.escape(value)}"]`);
    if (btn && (btn.offsetLeft !== target.current.l || btn.offsetLeft + btn.offsetWidth !== target.current.r)) {
      place(false);
    }
  });
  useLayoutEffect(
    () => () => {
      runs.current.forEach((run) => run.stop());
    },
    [],
  );
  // Re-measure only on real size changes (fonts loading, window resizing). Attached once:
  // a fresh observer fires immediately, which would snap the thumb mid-spring.
  useEffect(() => {
    let last = "";
    const ro = new ResizeObserver(([entry]) => {
      const size = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
      // a control first measured while hidden (inside a dialog that is not shown yet) has a
      // zero-width thumb: place it the moment it gets a real size
      const unplaced = edges.current.r <= edges.current.l && entry.contentRect.width > 0;
      if (unplaced || (last && size !== last)) place(false);
      last = size;
    });
    if (root.current) ro.observe(root.current);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      ref={root}
      className={`seg ${fill ? "seg--fill" : ""} ${small ? "seg--sm" : ""}`}
      role="tablist"
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>("button");
        const from = Array.from(buttons).indexOf(document.activeElement as HTMLButtonElement);
        const i =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? options.length - 1
              : (from + (e.key === "ArrowRight" ? 1 : -1) + options.length) % options.length;
        e.preventDefault();
        buttons[i].focus();
        if (options[i].value !== value) onChange(options[i].value);
      }}
    >
      <span className="thumb" ref={thumb} />
      {options.map((o) => (
        <button
          key={o.value}
          data-v={o.value}
          className={o.value === value ? "on" : ""}
          role="tab"
          tabIndex={o.value === value ? 0 : -1}
          aria-selected={o.value === value}
          onPointerDown={(e) => {
            if (e.button === 0 && o.value !== value) onChange(o.value);
          }}
          onClick={() => o.value !== value && onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
