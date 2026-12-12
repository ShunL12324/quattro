// Segmented control (design/css/controls.css .seg, design/js/flow.js select()): the selected
// segment paints its own plate; on a change a temporary plate travels from the old segment to the
// new one (a FLIP of position and width), then gives way to the selected segment's own plate.
import { type ReactNode, useLayoutEffect, useRef } from "react";

import { animate } from "../design/motion";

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
  className = "",
  label,
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (v: T) => void;
  fill?: boolean;
  small?: boolean;
  className?: string;
  /** the tab list's name, when the tabs alone do not say what they switch */
  label?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef(value);

  useLayoutEffect(() => {
    const seg = root.current;
    const before = shown.current;
    shown.current = value;
    if (!seg || before === value) return;
    const pick = (v: string) => seg.querySelector<HTMLElement>(`button[data-v="${CSS.escape(v)}"]`);
    const btn = pick(value);
    // from a plate still on its way, else from the segment selected before
    const moving = seg.querySelector<HTMLElement>(":scope > .thumb");
    const first = (moving ?? pick(before))?.getBoundingClientRect();
    seg.querySelectorAll(":scope > .thumb").forEach((t) => t.remove());
    if (!btn || !first?.width || !btn.offsetWidth) return;
    const end = btn.getBoundingClientRect();
    const bounds = seg.getBoundingClientRect();
    const plate = document.createElement("span");
    plate.className = "thumb";
    plate.style.cssText = `left:${end.left - bounds.left}px;top:${end.top - bounds.top}px;width:${end.width}px;height:${end.height}px`;
    seg.append(plate);
    const run = animate(
      plate,
      [
        { transform: `translate(${first.x - end.x}px,${first.y - end.y}px) scale(${first.width / end.width},1)` },
        { transform: "none" },
      ],
      320,
      "ease",
    );
    if (!run) return plate.remove();
    run.onfinish = run.oncancel = () => plate.remove();
  }, [value]);

  return (
    <div
      ref={root}
      className={`seg ${fill ? "seg--fill" : ""} ${small ? "seg--sm" : ""} ${className}`}
      role="tablist"
      aria-label={label}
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
      {options.map((o) => (
        <button
          key={o.value}
          data-v={o.value}
          className={o.value === value ? "on" : ""}
          aria-pressed={o.value === value}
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
