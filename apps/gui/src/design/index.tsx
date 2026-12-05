// React bindings for the design system: icons, avatars, engine marks, the logo,
// stage pips and flags. The drawings themselves live in ./lib (shared with design/).
import { useMemo } from "react";
import type { Member } from "../lib/api";

type Lib = { [k: string]: (...a: never[]) => string } & Record<string, unknown>;
const lib = (name: string) => (window as unknown as Record<string, Lib>)[name];

/** Raw SVG markup inside a box that does not affect layout. */
function Svg({ html, className = "" }: { html: string; className?: string }) {
  return <span className={`svgbox ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const html = useMemo(() => (lib("QIcons").icon as (n: string, o: object) => string)(name, { size }), [name, size]);
  return <Svg html={html} />;
}

export function iconMotion(svg: Element | null | undefined, on: boolean) {
  if (svg) (lib("Q").iconMotion as unknown as ((el: Element, active: boolean) => void) | undefined)?.(svg, on);
}

export type EngineId = "claude" | "codex" | "agy";
export function EngineMark({ id, size = 14, color = false }: { id: string; size?: number; color?: boolean }) {
  const html = useMemo(() => (lib("QEngines").engineMark as (i: string, o: object) => string)(id, { size, mode: color ? "color" : "mono" }), [id, size, color]);
  return <Svg html={html} />;
}

export function LogoMark({ size = 18 }: { size?: number }) {
  return <Svg html={(lib("QLogo").mark as (o: object) => string)({ size })} />;
}
export function Wordmark({ height = 9 }: { height?: number }) {
  return <Svg html={(lib("QWordmark").wordmark as (o: object) => string)({ height })} />;
}

// ------------------------------------------------------------------ avatars
type Avatars = { assign: (id: string, o: { lead?: boolean; taken?: string[] }) => { form: string }; svg: (form: string) => string };
const avatars = () => lib("QAvatars") as unknown as Avatars;

/** Stable, team-unique portraits: assigned in join order, the lead always gets the director. */
export function formsFor(members: Member[]): Record<string, string> {
  const out: Record<string, string> = {};
  const taken: string[] = [];
  for (const m of [...members].sort((a, b) => a.id - b.id)) {
    const { form } = avatars().assign(`${m.group_id}:${m.name}`, { lead: m.is_lead, taken });
    taken.push(form);
    out[m.name] = form;
  }
  return out;
}

const SIZES = { sm: "av--sm", md: "", lg: "av--lg", xl: "av--xl", xxl: "av--2xl" } as const;
export function Avatar({ form, seed, size = "md", title, typing = false }: { form?: string; seed?: string; size?: keyof typeof SIZES; title?: string; typing?: boolean }) {
  const html = useMemo(() => {
    const resolved = form || (seed ? avatars().assign(seed, {}).form : "");
    return resolved ? avatars().svg(resolved) : "";
  }, [form, seed]);
  return <span className={`av ${SIZES[size]} ${typing ? "is-typing" : ""}`} title={title} dangerouslySetInnerHTML={{ __html: html }} />;
}

// ------------------------------------------------------------------ stages & flags
export const STAGES = ["待开始", "进行中", "已完成"] as const;
export const STATUS_STAGE: Record<string, number> = { todo: 0, doing: 1, done: 2 };
const DONE = STAGES.length - 1;
// compact pips show a finished card as all dots; the large stepper marks 已完成 as the current stage
const pip = (stage: number, i: number, lg = false) => (i < stage || (!lg && stage >= DONE) ? "past" : i === stage ? "now" : "");

export function Pips({ stage, bare = false, lg = false, labels }: { stage: number; bare?: boolean; lg?: boolean; labels?: string[] }) {
  const names = labels ?? [...STAGES];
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
          {STAGES[Math.min(stage, DONE)]}
        </span>
      )}
    </span>
  );
}

const FLAGS: Record<string, [string, string, string]> = {
  review: ["flag--review", "stage-review", "待评审"],
  blocked: ["flag--blocked", "stage-blocked", "受阻"],
  needs: ["flag--needs", "at", "待你决定"],
};
export function Flag({ kind }: { kind: string }) {
  const f = FLAGS[kind];
  if (!f) return null;
  return (
    <span className={`flag ${f[0]}`}>
      <Icon name={f[1]} size={12} />
      {f[2]}
    </span>
  );
}

export function WorkDot() {
  return <span className="work-dot" aria-label="工作中" />;
}

/** Group mark: two letters on a small tile. */
export const groupMark = (name: string) => {
  const parts = name.trim().split(/[-_\s.]+/).filter(Boolean);
  const s = parts.length > 1 ? ([...parts[0]][0] ?? "") + ([...parts[1]][0] ?? "") : [...name.trim()].slice(0, 2).join("");
  return s.toUpperCase();
};
