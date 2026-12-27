// The Members view: the threads in progress as places in one space, with their tasks and who is at them. What somebody
// does, what waits for the boss and what has to do with what is seen there; a question is answered over it.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import type { Group } from "../../lib/api";
import { actions, getState, useStore, useTeam } from "../../lib/store";
import { type Seen, type Standing, standingOf } from "../../lib/threads";
import { useNow } from "../chat/runs";
import { type Band, bandReader, floorThreads, type Held, hold } from "../office/band/who";
import { onAct } from "../office/live/acts";
import { type Model, modelReader, nowReader } from "./model";
import type { Say } from "./names";
import { Question } from "./Question";
import { Row, Words } from "./Row";
import type { mountSpace, Space } from "./space";

/** How long a thread stays as it is after its question was answered here. */
const ANSWERED = 2000;
/** A view lower than this has no room for the space over the list. */
const LOW = 280;
/** This computer cannot draw the space: found out once. */
let noSpace = false;
// The first visit loads the 3D code on demand. Later visits can draw before
// the replacement panel is painted, without an empty frame in between.
let mount: typeof mountSpace | undefined;
async function loadSpace() {
  const mod = await import("./space");
  mount = mod.mountSpace;
  return mount;
}

/** A decision of the boss is open there. */
const asks = (g: Group, seen: Seen) =>
  g.work && g.project !== undefined ? standingOf(g, seen) === "asks" : !!g.waiting;

interface Shown {
  project: number;
  /** The open thread; null in Headquarters. */
  here: number | null;
  /** Everybody's places are read. */
  known: boolean;
  asked: Asked | null;
  onAsk: (thread: number, at: { x: number; y: number }) => void;
}
interface Asked {
  thread: number;
  at: { x: number; y: number };
}

export function SpaceView({ project, active }: { project: number; active: number }) {
  const { t } = useTranslation("app");
  const box = useRef<HTMLElement>(null);
  const [flat, setFlat] = useState(noSpace);
  const [low, setLow] = useState(false);
  const [drawnEver, setDrawnEver] = useState(false);
  useLayoutEffect(() => {
    const view = box.current!.closest(".team-surface")!;
    const check = () => {
      if (!view.clientHeight) return;
      const next = view.clientHeight < LOW;
      setLow(next);
      if (!next) setDrawnEver(true);
    };
    check();
    const watch = new ResizeObserver(check);
    watch.observe(view);
    return () => watch.disconnect();
  }, []);
  const rows = flat || low;
  const keepDrawn = !flat && (!low || drawnEver);
  const connected = useStore((s) => s.connected);
  const threads = useStore((s) =>
    floorThreads(s.groups, project, null)
      .map((g) => g.id)
      .join(),
  );
  // the threads not opened yet are read together; after that the events keep them up to date
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (connected !== false)
      void Promise.all([actions.loadOffice(project), actions.loadProjectCards(project)]).finally(() => setRead(true));
  }, [project, threads, connected]);
  const known = useStore(
    (s) => read || threads.split(",").every((id) => s.members[Number(id)]?.length && s.cards[Number(id)]),
  );

  // what they ask, in the threads not opened yet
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
  // (a question is closed by going to another thread, whichever way)
  const [was, setWas] = useState(active);
  if (was !== active) {
    setWas(active);
    setAsked(null);
  }
  const [answered, setAnswered] = useState<{ id: number; name: string } | null>(null);
  const waiting = useStore((s) => s.groups.some((g) => g.id === asked?.thread && asks(g, s.seen)));
  const asking = waiting ? asked : null;
  const onAsk = useCallback((thread: number, at: Asked["at"]) => {
    const { groups, seen } = getState();
    // (what is only said to the boss is answered in the thread)
    if (!groups.some((g) => g.id === thread && asks(g, seen))) return void actions.open(thread);
    setAsked((was) => (was?.thread === thread ? null : { thread, at }));
  }, []);
  const shown = { project, here: active === project ? null : active, known, asked: asking, onAsk };
  return (
    <section ref={box} className={rows ? "band is-flat" : "band"} aria-label={t("space.title")}>
      {rows && <Flat {...shown} answered={answered} />}
      {keepDrawn && (
        <Drawn
          {...shown}
          hidden={low}
          onFail={() => {
            noSpace = true;
            setFlat(true);
          }}
        />
      )}
      {asking && (
        <Question
          key={asking.thread}
          thread={asking.thread}
          at={asking.at}
          band={box}
          onClose={() => setAsked(null)}
          onAnswered={(name) => {
            setAnswered({ id: asking.thread, name });
            setAsked(null);
          }}
        />
      )}
    </section>
  );
}

const dark = () => document.documentElement.dataset.theme !== "paper";

function Drawn({ project, here, known, onAsk, onFail, hidden }: Shown & { onFail: () => void; hidden: boolean }) {
  const { t } = useTranslation("app");
  const host = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState<Space | null>(null);
  const forms = useForms(useTeam(project));
  // Moving the camera to another thread usually leaves the floor exactly as it was.
  const read = useMemo(() => modelReader(project, forms), [project, forms]);
  const model = useStore((s) => read(s, here));
  const say = useSay(model);

  const latest = useRef({ say, onAsk, onFail });
  useLayoutEffect(() => {
    latest.current = { say, onAsk, onFail };
  });
  useLayoutEffect(() => {
    let made: Space | null = null;
    let live = true;
    const fail = (e: unknown) => {
      if (!live) return;
      console.error("the space cannot be drawn", e);
      latest.current.onFail();
    };
    const start = async () => {
      const create = mount ?? (await loadSpace());
      if (!live) return;
      made = create(host.current!, {
        dark: dark(),
        home: project,
        say: latest.current.say,
        onThread: (id) => void actions.open(id ?? project),
        onPerson: (name, thread) => actions.openMember(name, thread),
        onTask: actions.openCard,
        onAsk: (thread, at) => latest.current.onAsk(thread, at),
      });
      setSpace(made);
    };
    void start().catch(fail);
    const theme = new MutationObserver(() => made?.theme(dark()));
    theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => {
      live = false;
      theme.disconnect();
      made?.stop(true);
      setSpace(null);
    };
  }, [project]);

  // (the words first: a picture with new people already knows what they do)
  useLayoutEffect(() => space?.say(say), [space, say]);
  useLayoutEffect(() => space?.focus(here), [space, here]);
  useLayoutEffect(() => {
    // (an error in the picture costs the picture, not the app: the list is there instead)
    try {
      space?.set(model, known);
    } catch (e) {
      console.error("the space cannot be drawn", e);
      latest.current.onFail();
    }
  }, [space, model, known]);

  // what really happens in the project and its threads
  const rooms = [...new Set([project, ...model.zones.map((z) => z.id)])].join();
  useEffect(() => {
    if (!space) return;
    const off = rooms.split(",").map((room) => onAct(Number(room), space.act));
    return () => off.forEach((stop) => stop());
  }, [space, rooms]);

  return (
    <>
      <div ref={host} className="space" hidden={hidden} />
      {!hidden && known && !model.zones.length && <p className="space-empty">{t("office.allFree")}</p>}
    </>
  );
}

/** The words of the space, and what everybody in it does now. */
function useSay(model: Model): Say {
  const { t } = useTranslation("app");
  const { t: tr } = useTranslation("chat");
  const now = useStore(
    useMemo(() => nowReader(model, (kind) => tr(`run.now.${kind}`), t("office.failed")), [model, t, tr]),
  );
  return useMemo(
    () => ({
      doing: now,
      back: t("space.back"),
      asks: t("office.asks"),
      blocked: t("space.blocked"),
      handed: t("space.handed"),
      nobody: t("space.nobody"),
      state: (standing: Standing) =>
        standing === "failed" || standing === "stopped"
          ? t(`threads.${standing}`)
          : standing === "blocked"
            ? t("space.blocked")
            : t(`threads.state.${standing === "quiet" ? "asks" : standing}`),
      count: (done, count) => t("space.count", { done, count }),
      far: (done, total) => t("space.far", { done, total }),
      steps: (done, count) => t("space.steps", { done, count }),
      more: (count) => t("space.more", { count }),
      past: (count) => t("space.past", { count }),
      others: (count) => t("space.others", { count }),
      calls: (thread) => t("space.calls", { thread }),
      held: (is) =>
        is === "ask"
          ? t("office.asks")
          : is === "failed" || is === "stopped"
            ? t(`threads.${is}`)
            : is === "waits"
              ? t("threads.state.waits")
              : t(is === "bad" ? "space.blocked" : "space.handed"),
      waits: (threads) => t("threads.waitsOn", { threads }),
      holds: (thread) => t("space.holds", { thread }),
      goal: (step) => t("space.goal", { step }),
      stuck: (step) => t("space.stuck", { step }),
      shares: (count, thread) => t("space.shares", { count, thread }),
    }),
    [now, t],
  );
}

function Flat({ project, here, asked, onAsk, answered }: Shown & { answered: { id: number; name: string } | null }) {
  const now = useNow(true, 60_000);
  const forms = useForms(useTeam(project));
  const key = useStore(useMemo(() => bandReader(project, forms, here, now), [project, forms, here, now]));
  const read = useMemo(() => JSON.parse(key) as Band, [key]);
  const [held, setHeld] = useState<Held | null>(null);
  const [was, setWas] = useState(answered);
  if (was !== answered) {
    setWas(answered);
    setHeld(answered && { ...answered, order: read.groups.map((g) => g.id) });
  }
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => setHeld(null), ANSWERED);
    return () => clearTimeout(timer);
  }, [held]);
  const band = useMemo(() => hold(read, held), [read, held]);
  const near = band.groups.some((g) => g.id === here) ? here : null;
  const words = (id: number) => {
    const g = band.groups.find((x) => x.id === id);
    if (!g) return null;
    return (
      <Words
        group={g}
        project={project}
        now={now}
        here={id === near}
        answered={held?.id === id ? held.name : undefined}
        asking={asked?.thread === id}
        onAsk={(id, words) => {
          const r = words.getBoundingClientRect();
          onAsk(id, { x: r.left, y: r.bottom });
        }}
      />
    );
  };
  return <Row band={band} near={near} words={words} project={project} />;
}
