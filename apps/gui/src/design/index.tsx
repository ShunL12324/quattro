// React bindings for the design system: icons, avatars, engine marks, the logo,
// stage pips and flags. The drawings themselves live in ./lib (shared with design/).
import { Component, type CSSProperties, type RefObject, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { avatars, lib, stageName, STAGES } from "./helpers";
import { figureFor, headOf } from "./figures";
import { reshapeFrom } from "./motion";

// Each drawing's markup parsed once: a box gets a copy of the parsed nodes. Parsing the same SVG
// again for every icon and portrait of every row was most of the work of drawing a chat row.
const parsed = new Map<string, DocumentFragment>();
const drawn = new WeakMap<Element, string>();
/** A ref that fills its element with `html`, copied from the drawing parsed once. */
function useDrawing(html: string) {
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el || drawn.get(el) === html) return;
      let nodes = parsed.get(html);
      if (!nodes) {
        const t = document.createElement("template");
        t.innerHTML = html;
        parsed.set(html, (nodes = t.content));
      }
      el.replaceChildren(nodes.cloneNode(true));
      drawn.set(el, html);
    },
    [html],
  );
}

/** Raw SVG markup inside a box that does not affect layout. */
function Svg({ html, className = "" }: { html: string; className?: string }) {
  return <span className={`svgbox ${className}`} ref={useDrawing(html)} />;
}

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const html = useMemo(() => (lib("QIcons").icon as (n: string, o: object) => string)(name, { size }), [name, size]);
  return <Svg html={html} />;
}

/** A group's mark: one of the design's folded-metal figures (「折银」), chosen by a stable key (the
 *  group's id, or a computer-and-group key for one this app does not list), never by its name. Both
 *  theme finishes are images the stylesheet picks from (.group-icon), so a theme change redraws nothing. */
export function GroupMark({ id }: { id: number | string }) {
  const style = useMemo(() => {
    const url = lib("QGroupMarks").url as (k: number | string, size: number, light: boolean) => string;
    return { "--mark-dark": `url("${url(id, 20, false)}")`, "--mark-light": `url("${url(id, 20, true)}")` };
  }, [id]);
  return <span className="group-icon" style={style as CSSProperties} />;
}

export type EngineId = "claude" | "codex" | "agy";
export function EngineMark({ id, size = 14, color = false }: { id: string; size?: number; color?: boolean }) {
  const html = useMemo(
    () =>
      (lib("QEngines").engineMark as (i: string, o: object) => string)(id, { size, mode: color ? "color" : "mono" }),
    [id, size, color],
  );
  return <Svg html={html} />;
}

export function LogoMark({ size = 18 }: { size?: number }) {
  return <Svg html={(lib("QLogo").mark as (o: object) => string)({ size })} />;
}
export function Wordmark({ height = 9 }: { height?: number }) {
  return <Svg html={(lib("QWordmark").wordmark as (o: object) => string)({ height })} />;
}

// ------------------------------------------------------------------ avatars

const SIZES = { sm: "av--sm", md: "", lg: "av--lg big", xl: "av--xl big", xxl: "av--2xl big" } as const;
export function Avatar({
  form,
  seed,
  size = "md",
  title,
  working = false,
}: {
  form?: string;
  seed?: string;
  size?: keyof typeof SIZES;
  title?: string;
  /** the member is working: the kit's turning arc (design/css/identity.css .av.is-working) */
  working?: boolean;
}) {
  const html = useMemo(() => {
    const resolved = form || (seed ? figureFor(seed) : "");
    const head = headOf(resolved);
    // (the silver forms stay for the boss and the launch page)
    return head
      ? `<img class="face" src="${head}" alt="" draggable="false">`
      : resolved
        ? avatars().portrait(resolved)
        : "";
  }, [form, seed]);
  return (
    <span
      className={`av ${SIZES[size]} ${working ? "is-working" : ""}`}
      // a portrait with a title stands for that member; one beside the name is decoration
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true })}
      ref={useDrawing(html)}
    />
  );
}

const DONE = STAGES.length - 1;
// compact pips show a finished card as all dots; the large stepper marks 已完成 as the current stage
const pip = (stage: number, i: number, lg = false) =>
  i < stage || (!lg && stage >= DONE) ? "past" : i === stage ? "now" : "";

export function Pips({
  stage,
  bare = false,
  lg = false,
  labels,
}: {
  stage: number;
  bare?: boolean;
  lg?: boolean;
  labels?: string[];
}) {
  useTranslation();
  const names = labels ?? STAGES.map((_, i) => stageName(i));
  return (
    <span className={`track ${lg ? "track--lg" : ""} ${bare ? "bare" : ""} ${stage >= DONE ? "done" : ""}`}>
      <span className="pips">
        {names.map((n, i) =>
          lg ? (
            <span className="slot" key={i}>
              <i className={pip(stage, i, true)} />
              <span className={`lbl ${pip(stage, i, true)}`}>{n}</span>
            </span>
          ) : (
            <i key={i} className={pip(stage, i)} />
          ),
        )}
      </span>
      {!bare && !lg && (
        <span className="stage-txt">
          {stage >= DONE && <Icon name="check" size={12} />}
          {stageName(stage)}
        </span>
      )}
    </span>
  );
}

const FLAGS = {
  blocked: ["flag--blocked", "stage-blocked"],
  needs: ["flag--needs", "at"],
} as const;
export function Flag({ kind }: { kind: string }) {
  const { t } = useTranslation();
  if (!(kind in FLAGS)) return null;
  const [cls, icon] = FLAGS[kind as keyof typeof FLAGS];
  return (
    <span className={`flag ${cls}`}>
      <Icon name={icon} size={12} />
      {t(`flag.${kind as keyof typeof FLAGS}`)}
    </span>
  );
}

export function WorkDot() {
  const { t } = useTranslation();
  return <span className="work-dot" aria-label={t("status.working")} />;
}

/** Working, on an avatar's top-right corner: a yellow disc with an alarm clock in it,
 * its hand sweeping round and the clock giving a little ring-shake now and then.
 * Still frame (reduced motion): the clock at rest, hands at 12 and 3. */
export function BusyBadge() {
  const { t } = useTranslation();
  return (
    <span className="busy-badge" role="img" aria-label={t("status.working")}>
      <svg viewBox="0 0 18 18" aria-hidden>
        <g className="busy-clock">
          <path className="busy-bell" d="M2.9 6.3a2.5 2.5 0 0 1 3.4-3.4Z" />
          <path className="busy-bell" d="M15.1 6.3a2.5 2.5 0 0 0-3.4-3.4Z" />
          <circle className="busy-face" cx="9" cy="9.9" r="4.7" />
          <path className="busy-hour" d="M9 9.9h2" />
          <path className="busy-min" d="M9 9.9V7.1" />
        </g>
      </svg>
    </span>
  );
}

/**
 * Plays motion.ts reshapeFrom() on `target` whenever `shape` changes: read in the commit before React
 * changes the DOM (only a class has that moment), played once it has. Nothing on the first render, so
 * a list that mounts (a group switch) just shows its rows. Draws nothing itself.
 */
export class Reshape extends Component<{ shape: string; target: RefObject<HTMLElement | null> }> {
  getSnapshotBeforeUpdate(prev: Readonly<{ shape: string }>) {
    return prev.shape === this.props.shape ? null : (reshapeFrom(this.props.target.current) ?? null);
  }
  componentDidUpdate(_prev: unknown, _state: unknown, play: (() => void) | null) {
    play?.();
  }
  render() {
    return null;
  }
}
