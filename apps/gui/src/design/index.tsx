// React bindings for the design system: icons, avatars, engine marks, the logo,
// stage pips and flags. The drawings themselves live in ./lib (shared with design/).
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { avatars, lib, stageName, STAGES } from "./helpers";
/** Raw SVG markup inside a box that does not affect layout. */
function Svg({ html, className = "" }: { html: string; className?: string }) {
  return <span className={`svgbox ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const html = useMemo(() => (lib("QIcons").icon as (n: string, o: object) => string)(name, { size }), [name, size]);
  return <Svg html={html} />;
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

const SIZES = { sm: "av--sm", md: "", lg: "av--lg", xl: "av--xl", xxl: "av--2xl" } as const;
export function Avatar({
  form,
  seed,
  size = "md",
  title,
  typing = false,
}: {
  form?: string;
  seed?: string;
  size?: keyof typeof SIZES;
  title?: string;
  typing?: boolean;
}) {
  const html = useMemo(() => {
    const resolved = form || (seed ? avatars().assign(seed, {}).form : "");
    // the drawing names its animal in one language; the portrait is named here instead
    return resolved
      ? avatars()
          .svg(resolved)
          .replace(/ role="img" aria-label="[^"]*"/, ' aria-hidden="true"')
      : "";
  }, [form, seed]);
  return (
    <span
      className={`av ${SIZES[size]} ${typing ? "is-typing" : ""}`}
      title={title}
      // a portrait with a title stands for that member; one beside the name is decoration
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true })}
      dangerouslySetInnerHTML={{ __html: html }}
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

/** Working, on an avatar's top-right corner: a small disc with an arc going round. */
export function BusyBadge() {
  const { t } = useTranslation();
  return (
    <span className="busy-badge" role="img" aria-label={t("status.working")}>
      <svg viewBox="0 0 12 12" aria-hidden>
        <circle className="busy-track" cx="6" cy="6" r="3.5" />
        <path className="busy-arc" d="M6 2.5a3.5 3.5 0 0 1 3.5 3.5" />
      </svg>
    </span>
  );
}
