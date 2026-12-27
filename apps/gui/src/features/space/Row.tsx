// The Members view where nothing can be drawn in 3D: the threads in one row, with the heads of their people.
import { memo, type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "../../design";
import type { Group } from "../../lib/api";
import { shownName } from "../../lib/format";
import { prepares } from "../../lib/prepare";
import { rough } from "../../lib/span";
import { actions, useStore } from "../../lib/store";
import { type Standing, threadTitle } from "../../lib/threads";
import { tip } from "../../ui/tooltip";
import { type Band, type DeskGroup, sumOf } from "../office/band/who";

const REST = "rest";
const HEADS = 6;
/** One row of the threads, with the heads of their people, and all the others. */
export function Row({
  band,
  near,
  words,
  project,
}: {
  band: Band;
  near: number | null;
  words: (id: number) => ReactNode;
  project: number;
}) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = near === null ? null : row.current!.querySelector(`[data-group="${near}"]`);
    if (el) el.scrollIntoView({ block: "nearest", inline: "center" });
    else row.current!.scrollTo({ left: 0 });
  }, [near]);
  const { t } = useTranslation("app");
  const ids = [...band.groups.map((g) => String(g.id)), REST];
  const at = (id: string) => band.people.filter((p) => (id === REST ? p.at === null : p.at === id));
  return (
    <div ref={row} className="band-row">
      {ids.map((id) => {
        const people = at(id);
        return (
          <div
            key={id}
            className="band-group"
            data-group={id}
            data-away={near !== null && id !== String(near) ? "" : undefined}
          >
            <div className="band-heads">
              {people.slice(0, HEADS).map((p) => (
                <button
                  key={p.name}
                  type="button"
                  aria-label={shownName(p.name)}
                  {...tip(shownName(p.name))}
                  onClick={() => actions.openMember(p.name, Number(id) || project)}
                >
                  <Avatar form={p.figure} size="md" />
                </button>
              ))}
              {people.length > HEADS && (
                <button type="button" onClick={() => void actions.open(Number(id) || project)}>
                  +{people.length - HEADS}
                </button>
              )}
            </div>
            {id === REST ? (
              <span className="band-note">{t("office.resting", { count: sumOf(band).free })}</span>
            ) : (
              words(Number(id))
            )}
          </div>
        );
      })}
    </div>
  );
}

const TONES: Partial<Record<Standing, string>> = { asks: "warn", quiet: "warn", failed: "bad", blocked: "bad" };

/** At the desks of a thread: its name, and how it stands. */
export const Words = memo(function Words({
  group: { id, standing },
  project,
  now,
  here,
  answered,
  asking,
  onAsk,
}: {
  group: DeskGroup;
  project: number;
  now: number;
  here: boolean;
  /** Who asked, right after the answer. */
  answered?: string;
  asking: boolean;
  onAsk: (id: number, words: HTMLElement) => void;
}) {
  const { t } = useTranslation("app");
  const g = useStore((s) => s.groups.find((x) => x.id === id));
  const after = useStore((s) => {
    const names = g?.work?.waiting_on?.flatMap((w) => {
      const other = s.groups.find((x) => x.project === project && x.id === w);
      return other ? [threadTitle(other)] : [];
    });
    return names?.join(", ") ?? "";
  });
  if (!g) return null;
  const note = answered
    ? t("office.answered", { name: shownName(answered) })
    : standing === "asks"
      ? t("office.asks")
      : standing === "failed" || standing === "stopped"
        ? t(`threads.${standing}`)
        : standing === "blocked"
          ? t("space.blocked")
          : standing === "working"
            ? lasts(g, now)
            : standing === "waits" && after
              ? t("threads.waitsOn", { threads: after })
              : t(`threads.state.${standing === "quiet" ? "asks" : standing}`);
  const tone = answered ? undefined : TONES[standing];
  return (
    <div className="band-label" data-tone={tone} data-here={here ? "" : undefined}>
      <button
        type="button"
        className="band-title"
        aria-current={here || undefined}
        {...prepares(() => id)}
        onClick={() => void actions.open(here ? project : id)}
      >
        {threadTitle(g)}
      </button>
      {standing === "asks" && !answered ? (
        <button
          type="button"
          className="band-note band-asks"
          aria-expanded={asking}
          onClick={(e) => onAsk(id, e.currentTarget)}
        >
          {note}
        </button>
      ) : (
        note && <span className="band-note">{note}</span>
      )}
    </div>
  );
});

/** Since when it is as it is, once that is a minute. */
function lasts(g: Group, now: number) {
  const seconds = g.work?.since ? (now - Date.parse(g.work.since)) / 1000 : 0;
  return seconds >= 60 ? rough(seconds) : "";
}
