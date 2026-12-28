// The Members view: project overview of all active and resting threads, or the focused thread's full 2D plan with
// 3D heads. Questions waiting for the boss can be answered right over the view.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Group } from "../../lib/api";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { type Seen, standingOf } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { floorThreads } from "../office/band/who";
import { FlatOverview } from "./FlatOverview";
import { FlatPlan } from "./FlatPlan";
import { modelReader, nowReader } from "./model";
import { Question } from "./Question";

/** How long an answered confirmation stays visible in the overview row. */
const ANSWERED = 2000;

/** A decision of the boss is open there. */
const asks = (g: Group, seen: Seen) =>
  g.work && g.project !== undefined ? standingOf(g, seen) === "asks" : !!g.waiting;

interface Asked {
  thread: number;
  at: { x: number; y: number };
  /** Exact decision message ID when opened from a task card/detail; omitted for overview first-pending. */
  askId?: number;
}

export function SpaceView({ project, active }: { project: number; active: number }) {
  const { t } = useTranslation("app");
  const { t: tr } = useTranslation("chat");
  const box = useRef<HTMLElement>(null);
  const connected = useStore((s) => s.connected);
  const threads = useStore((s) =>
    floorThreads(s.groups, project, null)
      .map((g) => g.id)
      .join(),
  );

  // Read project threads, members, and cards together; live events keep them current afterwards.
  const [readProject, setReadProject] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    if (connected !== false) {
      void Promise.all([actions.loadOffice(project), actions.loadProjectCards(project)]).finally(() => {
        if (live) setReadProject(project);
      });
    }
    return () => {
      live = false;
    };
  }, [project, threads, connected]);

  const known = useStore(
    (s) =>
      readProject === project ||
      (threads.length > 0 && threads.split(",").every((id) => s.members[Number(id)]?.length && s.cards[Number(id)])),
  );

  // Load pending questions for threads not opened yet.
  const open = useStore((s) =>
    s.groups
      .filter((g) => threads.split(",").includes(String(g.id)) && g.waiting && !s.asks[g.id])
      .map((g) => g.id)
      .join(),
  );
  useEffect(() => {
    if (open && connected !== false) void actions.loadAsks(open.split(",").map(Number));
  }, [open, connected]);

  const [asked, setAsked] = useState<Asked | null>(null);
  const [answered, setAnswered] = useState<{ id: number; name: string } | null>(null);
  // Close an open question card when switching threads or projects.
  const [was, setWas] = useState({ project, active });
  if (was.project !== project || was.active !== active) {
    setWas({ project, active });
    setAsked(null);
    if (was.project !== project) setAnswered(null);
  }
  useEffect(() => {
    if (!answered) return;
    const timer = setTimeout(() => setAnswered(null), ANSWERED);
    return () => clearTimeout(timer);
  }, [answered]);

  const stillPending = useStore((s) => {
    if (!asked) return false;
    if (!s.groups.some((g) => g.id === asked.thread && asks(g, s.seen))) return false;
    if (asked.askId === undefined) return true;
    const list = s.asks[asked.thread];
    return list === undefined || list.some((m) => m.id === asked.askId);
  });
  if (asked && !stillPending) setAsked(null);
  const asking = stillPending ? asked : null;
  const onAsk = useCallback((thread: number, at: Asked["at"], askId?: number) => {
    const { groups, seen, asks: byThread } = getState();
    // What is only said to the boss (no structured decision) is answered in the thread chat.
    if (!groups.some((g) => g.id === thread && asks(g, seen))) return void actions.open(thread);
    if (askId !== undefined) {
      const list = byThread[thread];
      if (list !== undefined && !list.some((m) => m.id === askId)) return;
    }
    setAsked((prev) => (prev?.thread === thread && prev.askId === askId ? null : { thread, at, askId }));
  }, []);

  const here = active === project ? null : active;
  const forms = useForms(useTeam(project));
  const readModel = useMemo(() => modelReader(project, forms), [project, forms]);
  const model = useStore((s) => readModel(s, here));
  const now = useStore(
    useMemo(() => nowReader(model, (kind) => tr(`run.now.${kind}`), t("office.failed")), [model, t, tr]),
  );
  const activeZone = here !== null ? model.zones.find((z) => z.id === here) : undefined;

  return (
    <section ref={box} className="band" aria-label={t("space.title")}>
      {activeZone ? (
        <FlatPlan zone={activeZone} project={project} onAsk={onAsk} />
      ) : (
        <FlatOverview
          model={model}
          project={project}
          known={known}
          now={now}
          answered={answered}
          asking={asking}
          onAsk={onAsk}
        />
      )}
      {asking && (
        <Question
          key={`${asking.thread}:${asking.askId ?? "first"}`}
          thread={asking.thread}
          askId={asking.askId}
          at={asking.at}
          band={box}
          onClose={() => setAsked((current) => (current === asking ? null : current))}
          onAnswered={(name) => {
            setAnswered({ id: asking.thread, name });
            setAsked((current) => (current === asking ? null : current));
          }}
        />
      )}
    </section>
  );
}
