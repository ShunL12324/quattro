// The office at the top of the side panel: the floor with everybody at their desks, the words under each group, and a
// question answered where it is asked.
import { type CSSProperties, memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../../design";
import { useForms } from "../../../design/helpers";
import { type Group, type Message, sibling } from "../../../lib/api";
import { shownName } from "../../../lib/format";
import { prepares } from "../../../lib/prepare";
import { rough } from "../../../lib/span";
import { actions, ChatGroup, useStore, useTeam } from "../../../lib/store";
import { type Standing, threadTitle } from "../../../lib/threads";
import { pushLayer } from "../../../ui/dialogLayers";
import { tip } from "../../../ui/tooltip";
import { Decision } from "../../chat/Decision";
import { useNow } from "../../chat/runs";
import { brief, currentAction, waitingText } from "../../runs/format";
import type { Floor, Place } from "./floor";
import { type Band, bandReader, type DeskGroup, FLOOR_STATE, floorThreads, type Held, hold, nameOf } from "./who";

const LEAD = "lead";
const FREE = "free";
/** How long a group stays as it is after its question was answered here. */
const ANSWERED = 2000;
/** This computer cannot draw the floor: found out once. */
let noFloor = false;

/** `onTeam`: shows everybody as a list. */
export function OfficeBand({ project, active, onTeam }: { project: number; active: number; onTeam: () => void }) {
  const { t } = useTranslation("app");
  const box = useRef<HTMLElement>(null);
  const [flat, setFlat] = useState(noFloor);
  const connected = useStore((s) => s.connected);
  const threads = useStore((s) =>
    floorThreads(s.groups, project, null)
      .map((g) => g.id)
      .join(),
  );
  // the threads not opened yet are read together; after that the events keep them up to date
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (connected !== false) void actions.loadOffice(project).finally(() => setRead(true));
  }, [project, threads, connected]);
  // (nobody is put anywhere before it is known where they all are: the floor would be built twice)
  const known = useStore((s) => read || threads.split(",").every((id) => s.members[Number(id)]?.length));
  const now = useNow(true, 60_000);
  const forms = useForms(useTeam(project));
  const here = active === project ? null : active;
  const reader = useMemo(() => bandReader(project, forms, here, now), [project, forms, here, now]);
  const key = useStore(reader);
  const [held, setHeld] = useState<Held | null>(null);
  const band = useMemo(() => hold(JSON.parse(key) as Band, held), [key, held]);
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => setHeld(null), ANSWERED);
    return () => clearTimeout(timer);
  }, [held]);

  const [asked, setAsking] = useState<number | null>(null);
  const asking = band.groups.some((g) => g.id === asked && g.standing === "asks") ? asked : null;
  const near = band.groups.some((g) => g.id === here) ? here : null;
  const lead = band.people.find((p) => p.lead && p.at === null);

  const words = (id: string): ReactNode => {
    if (id === LEAD)
      return (
        <div className="band-label">
          <span className="band-title">{lead && shownName(lead.name)}</span>
          <span className="band-note">{t("office.lead")}</span>
        </div>
      );
    if (id === FREE)
      return (
        <div className="band-label">
          <span className="band-title">
            {band.free ? t("office.resting", { count: band.free }) : t("office.noneFree")}
          </span>
        </div>
      );
    const g = band.groups.find((x) => String(x.id) === id)!;
    const busy = band.people.filter((p) => p.at === id && ["type", "read", "watch"].includes(p.does)).length;
    return (
      <Words
        group={g}
        project={project}
        now={now}
        busy={busy}
        here={g.id === near}
        answered={held?.id === g.id ? held.name : undefined}
        asking={asking === g.id}
        onAsk={setAsking}
      />
    );
  };
  const groups = band.groups.map((g) => String(g.id));
  const ids = known
    ? [
        ...groups.slice(0, band.ahead),
        ...(lead ? [LEAD] : []),
        ...groups.slice(band.ahead),
        ...((band.free || !flat) && band.people.some((p) => !p.lead) ? [FREE] : []),
      ]
    : [];
  return (
    <section ref={box} className={flat ? "band is-flat" : "band"} aria-label={t("office.title")}>
      {flat ? (
        <Row ids={ids} band={band} near={near} words={words} project={project} onTeam={onTeam} />
      ) : (
        <Drawn
          known={known}
          ids={ids}
          band={band}
          near={near}
          words={words}
          project={project}
          onTeam={onTeam}
          onFail={() => {
            noFloor = true;
            setFlat(true);
          }}
        />
      )}
      {asking !== null && (
        <Question
          key={asking}
          thread={asking}
          band={box}
          onClose={() => setAsking(null)}
          onAnswered={(name) => {
            setHeld({ id: asking, name, order: band.groups.map((g) => g.id), ahead: band.ahead });
            setAsking(null);
          }}
        />
      )}
    </section>
  );
}

// ----------------------------------------------------------------------------------------------------------- words

const TONES: Partial<Record<Standing, string>> = { asks: "warn", quiet: "warn", failed: "bad" };

/** Under a group of desks: its thread, and why it looks as it does. */
const Words = memo(function Words({
  group: { id, standing },
  project,
  now,
  busy,
  here,
  answered,
  asking,
  onAsk,
}: {
  group: DeskGroup;
  project: number;
  now: number;
  busy: number;
  here: boolean;
  /** Who asked, right after the answer. */
  answered?: string;
  asking: boolean;
  onAsk: (id: number | null) => void;
}) {
  const { t } = useTranslation("app");
  const g = useStore((s) => s.groups.find((x) => x.id === id));
  const after = useStore((s) => {
    const names = g?.work?.waiting_on?.flatMap((w) => {
      const other = s.groups.find((x) => x.project === project && x.id === sibling(id, w));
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
        : standing === "working"
          ? [t("office.atWork", { count: busy || (g.at_work?.length ?? 0) }), lasts(g, now)].filter(Boolean).join(" · ")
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
          onClick={() => onAsk(asking ? null : id)}
        >
          {note}
        </button>
      ) : (
        <span className="band-note">{note}</span>
      )}
    </div>
  );
});

/** Since when it is as it is, once that is a minute. */
function lasts(g: Group, now: number) {
  const seconds = g.work?.since ? (now - Date.parse(g.work.since)) / 1000 : 0;
  return seconds >= 60 ? rough(seconds) : "";
}

// ------------------------------------------------------------------------------------------------------------- 3D

interface Shown {
  ids: string[];
  band: Band;
  near: number | null;
  words: (id: string) => ReactNode;
  project: number;
  onTeam: () => void;
}

const dark = () => document.documentElement.dataset.theme !== "paper";
const person = (name: string) => actions.setView("member", nameOf(name));

function Drawn({
  known,
  ids,
  band,
  near,
  words,
  project,
  onTeam,
  onFail,
}: Shown & { known: boolean; onFail: () => void }) {
  const { t } = useTranslation("app");
  const host = useRef<HTMLDivElement>(null);
  const written = useRef<HTMLDivElement>(null);
  const labels = useRef(new Map<string, HTMLElement>());
  const [floor, setFloor] = useState<Floor | null>(null);
  const [more, setMore] = useState({ left: 0, right: 0 });
  const [over, setOver] = useState<{ id: string | null; name: string | null }>({ id: null, name: null });
  const hint = useRef<HTMLDivElement>(null);
  const places = useRef<Place[]>([]);
  const failed = useRef(onFail);
  const listed = useRef(onTeam);
  const nearest = useRef(near);
  useEffect(() => {
    failed.current = onFail;
    listed.current = onTeam;
    nearest.current = near;
  });

  // (straight to the elements: while the view moves this happens at every picture)
  const [put] = useState(() => () => {
    for (const p of places.current) {
      const el = labels.current.get(p.id);
      if (!el) continue;
      const here = p.id === String(nearest.current);
      const x = here ? (p.corners[0].x + p.corners[2].x) / 2 : p.label.x;
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(p.label.y)}px)${here ? " translateX(-50%)" : ""}`;
      el.style.maxWidth = `${Math.round(p.width)}px`;
      el.style.opacity = String(p.shown);
      el.inert = p.shown < 0.4;
    }
  });
  useLayoutEffect(put);

  useEffect(() => {
    let made: Floor | null = null;
    let live = true;
    void import("./floor").then(
      ({ mountFloor }) => {
        if (!live) return;
        made = mountFloor(host.current!, {
          theme: dark() ? "dark" : "light",
          words: written.current,
          onGroup: (id) => void actions.open(Number(id) === nearest.current ? project : Number(id)),
          onPerson: person,
          onFree: () => listed.current(),
          onHover: (id, name) => setOver({ id, name }),
          onFail: () => live && failed.current(),
          onPlace(all, view) {
            places.current = all;
            put();
            const { left, right } = view.more;
            setMore((was) => (was.left === left && was.right === right ? was : { left, right }));
          },
        });
        setFloor(made);
      },
      () => live && failed.current(),
    );
    const theme = new MutationObserver(() => made?.theme(dark() ? "dark" : "light"));
    theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => {
      live = false;
      theme.disconnect();
      made?.stop();
      setFloor(null);
    };
  }, [project, put]);

  const looked = useRef<Floor | null>(null);
  useEffect(() => {
    if (known)
      floor?.set({
        groups: band.groups.map((g) => ({ id: String(g.id), state: FLOOR_STATE[g.standing] })),
        ahead: band.ahead,
        people: band.people,
      });
  }, [floor, band, known]);
  useEffect(() => {
    floor?.look(near === null ? null : String(near), { ms: looked.current === floor ? 420 : 0 });
    looked.current = floor;
  }, [floor, near]);

  return (
    <>
      <div
        ref={host}
        className="band-floor"
        data-cut={(near === null && more.left + more.right > 0) || undefined}
        style={{ "--out-left": `${more.left}px`, "--out-right": `${more.right}px` } as CSSProperties}
        onPointerMove={(e) => {
          const at = hint.current;
          if (!at) return;
          const r = e.currentTarget.getBoundingClientRect();
          at.style.translate = `${Math.min(e.clientX - r.left + 14, r.width - 220)}px ${e.clientY - r.top + 16}px`;
        }}
        onClick={(e) => {
          // the bare floor leads back
          if (near !== null && !e.defaultPrevented) void actions.open(project);
        }}
      />
      <div ref={written} className="band-words">
        {ids.map((id) => (
          <div
            key={id}
            ref={(el) => {
              if (el) labels.current.set(id, el);
              return () => void labels.current.delete(id);
            }}
            className="band-place"
            data-group={id}
            data-over={over.id === id ? "" : undefined}
          >
            {words(id)}
          </div>
        ))}
      </div>
      {(["left", "right"] as const).map(
        (side) =>
          near === null &&
          more[side] > 0 && (
            <button
              key={side}
              type="button"
              className={`band-more to-${side}`}
              aria-label={t("office.more")}
              {...tip(t("office.more"))}
              onClick={() => floor?.side(side === "left" ? -1 : 1)}
            >
              <Icon name="chevron-right" size={16} />
            </button>
          ),
      )}
      <div ref={hint} className="band-tip" data-on={over.name !== null ? "" : undefined}>
        {over.name !== null && <Hint project={project} band={band} name={over.name} />}
      </div>
    </>
  );
}

/** Who somebody is, and what they do now. */
function Hint({ project, band, name }: { project: number; band: Band; name: string }) {
  const { t } = useTranslation("app");
  const { t: tr } = useTranslation("chat");
  const p = band.people.find((x) => x.name === name);
  const m = useStore((s) => s.members[p?.at ? Number(p.at) : project]?.find((x) => x.name === nameOf(name)));
  const step = m?.status === "working" ? currentAction(m) : null;
  const does = step
    ? `${tr(`run.action.${step.kind}`)} ${brief(step)}`
    : m?.waiting
      ? waitingText(m.waiting)
      : p?.lead && p.at === null
        ? t("office.lead")
        : "";
  return (
    <>
      <b>{shownName(nameOf(name))}</b>
      {does}
    </>
  );
}

// ------------------------------------------------------------------------------------------------------ without 3D

const HEADS = 6;
/** One row of the same groups, with the heads of their people. */
function Row({ ids, band, near, words, project, onTeam }: Shown) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = near === null ? null : row.current!.querySelector(`[data-group="${near}"]`);
    if (el) el.scrollIntoView({ block: "nearest", inline: "center" });
    else row.current!.scrollTo({ left: 0 });
  }, [near]);
  const at = (id: string) =>
    band.people.filter((p) => (id === LEAD || id === FREE ? p.at === null && !p.lead === (id === FREE) : p.at === id));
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
                  aria-label={shownName(nameOf(p.name))}
                  {...tip(shownName(nameOf(p.name)))}
                  onClick={() => person(p.name)}
                >
                  <Avatar form={p.figure} size="md" />
                </button>
              ))}
              {people.length > HEADS && (
                <button
                  type="button"
                  onClick={() => (id === FREE ? onTeam() : void actions.open(Number(id) || project))}
                >
                  +{people.length - HEADS}
                </button>
              )}
            </div>
            {words(id)}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- a question, answered

function Question({
  thread,
  band,
  onClose,
  onAnswered,
}: {
  thread: number;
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
    const note = band.current!.querySelector(`[data-group="${thread}"] .band-asks`)!.getBoundingClientRect();
    const [w, h] = [el.offsetWidth, el.offsetHeight];
    const top = band.current!.getBoundingClientRect().top;
    const x = Math.max(12, Math.min(column.width - w - 12, note.left - column.left - 12));
    const y = Math.max(8, Math.min(note.bottom + 8, column.bottom - h - 12) - top);
    el.style.translate = `${x}px ${y}px`;
    const before = document.activeElement as HTMLElement | null;
    el.querySelector<HTMLElement>("input, button, textarea")?.focus({ preventScroll: true });
    const off = pushLayer({ el, page: true, close: () => close.current() });
    const outside = (e: globalThis.PointerEvent) => {
      if (e.target instanceof Element && !e.target.closest(".band-card, .band-asks")) close.current();
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      off();
      document.removeEventListener("pointerdown", outside);
      if (el.contains(document.activeElement) && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [drawn, band, thread]);
  if (!m) return null;
  return (
    <div ref={card} className="band-card">
      <ChatGroup value={thread}>
        <Decision m={m} groupId={thread} waiting names={names} heading="h2" onAnswered={() => onAnswered(m.sender)} />
      </ChatGroup>
    </div>
  );
}
