// The moving selection uses the label bounds for panel underlines and the whole button
// for segmented plates. The kit hands the paint back to the active item on arrival.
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
  onAgain,
  fill = false,
  small = false,
  className = "",
  label,
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (v: T) => void;
  /** the chosen one is pressed once more */
  onAgain?: () => void;
  fill?: boolean;
  small?: boolean;
  className?: string;
  /** the tab list's name, when the tabs alone do not say what they switch */
  label?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef(value);
  // (a press chooses at once: its click then lands on the chosen one)
  const chosen = useRef(value);

  useLayoutEffect(() => {
    const seg = root.current;
    const before = shown.current;
    shown.current = value;
    if (!seg || before === value) return;
    const pick = (v: string) => {
      const button = seg.querySelector<HTMLElement>(`button[data-v="${CSS.escape(v)}"]`);
      return button?.querySelector<HTMLElement>(".panel-tab-label") ?? button;
    };
    const target = pick(value);
    // A second press continues from the in-flight indicator.
    const moving = seg.querySelector<HTMLElement>(":scope > .thumb");
    const first = (moving ?? pick(before))?.getBoundingClientRect();
    seg.querySelectorAll(":scope > .thumb").forEach((t) => t.remove());
    seg.removeAttribute("data-sliding");
    if (!target || !first?.width || !target.offsetWidth) return;
    const end = target.getBoundingClientRect();
    const bounds = seg.getBoundingClientRect();
    const plate = document.createElement("span");
    plate.className = "thumb";
    plate.style.cssText = `left:${end.left - bounds.left}px;top:${end.top - bounds.top}px;width:${end.width}px;height:${end.height}px`;
    seg.append(plate);
    seg.setAttribute("data-sliding", "");
    const arrive = () => {
      // a plate that a second press replaced still ends its run; the newer one keeps the mark
      if (plate.isConnected) seg.removeAttribute("data-sliding");
      plate.remove();
    };
    const run = animate(
      plate,
      [
        { transform: `translate(${first.x - end.x}px,${first.y - end.y}px) scale(${first.width / end.width},1)` },
        { transform: "none" },
      ],
      "step",
      "ease",
    );
    if (!run) return arrive();
    run.onfinish = run.oncancel = arrive;
  }, [value]);

  return (
    <div
      ref={root}
      className={`seg ${fill ? "" : "fit"} ${small ? "mini" : ""} ${className}`}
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
            chosen.current = value;
            if (e.button === 0 && o.value !== value) onChange(o.value);
          }}
          onClick={(e) => {
            if (o.value !== value) onChange(o.value);
            else if (chosen.current === value || e.detail === 0) onAgain?.();
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
