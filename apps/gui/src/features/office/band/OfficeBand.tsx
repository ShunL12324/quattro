// The office at the top of the side panel: one floor with everybody at their desks, with a few words who it is and what
// they do, and at each thread's desks its name; a question answered where it is asked; and how it all stands, in counts.
import { memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { currentAction, subject, waitingText } from "../../runs/format";
import { onAct } from "../live/acts";
import type { Floor, GroupPlace, PersonPlace, View } from "./floor";
import { type Band, bandReader, type DeskGroup, FLOOR_STATE, floorThreads, type Held, hold, sumOf } from "./who";
import { putWords, type Size, TITLE } from "./words";

const REST = "rest";
/** How long a group stays as it is after its question was answered here. */
const ANSWERED = 2000;
/** This computer cannot draw the floor: found out once. */
let noFloor = false;

export function OfficeBand({ project, active }: { project: number; active: number }) {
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

  const words = (id: string): ReactNode => {
    const g = band.groups.find((x) => String(x.id) === id);
    if (!g) return null;
    return (
      <Words
        group={g}
        project={project}
        now={now}
        here={g.id === near}
        answered={held?.id === g.id ? held.name : undefined}
        asking={asking === g.id}
        onAsk={setAsking}
      />
    );
  };
  return (
    <section ref={box} className={flat ? "band is-flat" : "band"} aria-label={t("office.title")}>
      {flat ? (
        <Row band={band} near={near} words={words} project={project} />
      ) : (
        <Drawn
          known={known}
          band={band}
          near={near}
          words={words}
          project={project}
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
            setHeld({ id: asking, name, order: band.groups.map((g) => g.id) });
            setAsking(null);
          }}
        />
      )}
    </section>
  );
}

// ----------------------------------------------------------------------------------------------------------- words

const TONES: Partial<Record<Standing, string>> = { asks: "warn", quiet: "warn", failed: "bad" };

/** At the desks of a thread: its name, and how it stands. */
const Words = memo(function Words({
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
          onClick={() => onAsk(asking ? null : id)}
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

// ------------------------------------------------------------------------------------------------------------- 3D

interface Shown {
  band: Band;
  near: number | null;
  words: (id: string) => ReactNode;
  project: number;
}

const dark = () => document.documentElement.dataset.theme !== "paper";
const person = (name: string) => actions.setView("member", name);
const URGENT = ["ask", "stuck"];

function Drawn({ known, band, near, words, project, onFail }: Shown & { known: boolean; onFail: () => void }) {
  const { t } = useTranslation("app");
  const host = useRef<HTMLDivElement>(null);
  const written = useRef<HTMLDivElement>(null);
  const titles = useRef(new Map<string, HTMLElement>());
  const tags = useRef(new Map<string, HTMLElement>());
  const sizes = useRef(new Map<string, Size>());
  const [floor, setFloor] = useState<Floor | null>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const [over, setOver] = useState<{ id: string | null; name: string | null }>({ id: null, name: null });
  const hint = useRef<HTMLDivElement>(null);
  const places = useRef<{ groups: GroupPlace[]; people: PersonPlace[]; scale: number }>({
    groups: [],
    people: [],
    scale: 60,
  });
  const failed = useRef(onFail);
  const now = useRef({ near, band });
  useEffect(() => {
    failed.current = onFail;
    now.current = { near, band };
  });

  // (straight to the elements: while the view moves this happens at every picture)
  const [put] = useState(() => () => {
    const box = written.current;
    if (!box) return;
    const { band, near } = now.current;
    const at = new Map(places.current.people.map((p) => [p.name, p]));
    const done = putWords(
      { width: box.clientWidth, height: box.clientHeight },
      [],
      band.people.flatMap((p) => {
        const place = at.get(p.name);
        const size = places.current.scale * 0.5;
        return place && !place.walks
          ? [{ name: p.name, x: place.x, y: place.y + size / 2, size, worth: p.does === "free" ? 0.35 : 1 }]
          : [];
      }),
      band.people
        .flatMap((p) => {
          const [place, size] = [at.get(p.name), sizes.current.get(p.name)];
          // (in a thread the names of the others step back)
          if (!place || !size || (near !== null && p.at !== String(near))) return [];
          return [{ ...place, size, urgent: URGENT.includes(p.does) }];
        })
        .sort((a, b) => Number(a.walks) - Number(b.walks)),
      places.current.groups.flatMap((g) => {
        const el = titles.current.get(g.id);
        return el && near === null
          ? [{ ...g, width: el.offsetWidth, people: band.people.filter((p) => p.at === g.id).length }]
          : [];
      }),
    );
    for (const [all, by] of [
      [titles.current, done.groups],
      [tags.current, done.people],
    ] as const)
      for (const [id, el] of all) {
        const p = by.get(id);
        const shown = !!p && p.is !== "none";
        if (shown) el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
        el.style.opacity = shown ? "1" : "0";
        el.inert = !shown;
        el.toggleAttribute("data-short", p?.is === "short");
      }
  });
  useLayoutEffect(put);
  const measured = useMemo(
    () => (name: string, size: Size) => {
      sizes.current.set(name, size);
      put();
    },
    [put],
  );

  useEffect(() => {
    let made: Floor | null = null;
    let live = true;
    void import("./floor").then(
      ({ mountFloor }) => {
        if (!live) return;
        made = mountFloor(host.current!, {
          theme: dark() ? "dark" : "light",
          words: written.current,
          onGroup: (id) => void actions.open(Number(id) === now.current.near ? project : Number(id)),
          onPerson: person,
          onHover: (id, name) => setOver({ id, name }),
          onFail: () => live && failed.current(),
          onPlace(groups, people, { scale, left, right }: View) {
            places.current = { groups, people, scale };
            put();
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

  // what really happens in the project and its threads
  const rooms = [project, ...band.groups.map((g) => g.id)].join();
  useEffect(() => {
    if (!floor) return;
    const off = [...new Set(rooms.split(",").map(Number))].map((room) => onAct(room, floor.act));
    return () => off.forEach((stop) => stop());
  }, [floor, rooms]);

  const looked = useRef<Floor | null>(null);
  useEffect(() => {
    if (known)
      floor?.set({
        groups: band.groups.map((g) => ({ id: String(g.id), state: FLOOR_STATE[g.standing] })),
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
        {known &&
          band.people
            .filter((p) => p.does !== "free")
            .map((p) => (
              <div
                key={p.name}
                ref={(el) => {
                  const all = tags.current;
                  if (el) all.set(p.name, el);
                  return () => void all.delete(p.name);
                }}
                className="band-tag"
                data-does={p.does}
              >
                <Tag project={project} name={p.name} at={p.at} onSize={measured} />
              </div>
            ))}
        {known &&
          band.groups.map((g) => (
            <div
              key={g.id}
              ref={(el) => {
                const all = titles.current;
                if (el) all.set(String(g.id), el);
                return () => void all.delete(String(g.id));
              }}
              className="band-place"
              style={{ height: TITLE }}
              data-group={g.id}
              data-over={over.id === String(g.id) ? "" : undefined}
            >
              {words(String(g.id))}
            </div>
          ))}
      </div>
      {(["left", "right"] as const).map(
        (side) =>
          near === null &&
          more[side] && (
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

/** How the whole project stands, or the open thread: who works, who is stuck, what waits for the boss. */
export function OfficeCounts({ project, active }: { project: number; active: number }) {
  const { t } = useTranslation("app");
  const now = useNow(true, 60_000);
  const forms = useForms(useTeam(project));
  const here = active === project ? null : active;
  const reader = useMemo(() => bandReader(project, forms, here, now), [project, forms, here, now]);
  const key = useStore(reader);
  const { working, stuck, asks } = useMemo(() => sumOf(JSON.parse(key) as Band, here), [key, here]);
  return (
    <>
      <span data-tone={working ? "on" : undefined}>{t("office.nowWorking", { count: working })}</span>
      {stuck > 0 && <span data-tone="bad">{t("office.stuck", { count: stuck })}</span>}
      {asks > 0 && <span data-tone="warn">{t("office.waitsForYou", { count: asks })}</span>}
    </>
  );
}

/** What somebody does now, in a few words. */
function useStep(project: number, name: string, at: string | null) {
  const { t } = useTranslation("app");
  const { t: tr } = useTranslation("chat");
  const m = useStore((s) => s.members[at ? Number(at) : project]?.find((x) => x.name === name));
  if (m?.status === "error") return t("office.failed");
  if (m?.waiting) return m.waiting.kind === "boss" ? t("office.asks") : waitingText(m.waiting);
  const step = m?.status === "working" ? currentAction(m) : null;
  return step ? `${tr(`run.now.${step.kind}`)} ${subject(step, true)}`.trim() : "";
}

/** Over a head: who it is, and what they do. */
const Tag = memo(function Tag({
  project,
  name,
  at,
  onSize,
}: {
  project: number;
  name: string;
  at: string | null;
  onSize: (name: string, size: Size) => void;
}) {
  const who = useRef<HTMLElement>(null);
  const does = useRef<HTMLSpanElement>(null);
  const step = useStep(project, name, at);
  useLayoutEffect(() => {
    const short = who.current!.offsetWidth + 14;
    onSize(name, { short, full: step ? short + does.current!.offsetWidth + 6 : short });
  }, [name, step, onSize]);
  return (
    <>
      <b ref={who}>{shownName(name)}</b>
      <span ref={does}>{step}</span>
    </>
  );
});

/** Who somebody is, and what they do now. */
function Hint({ project, band, name }: { project: number; band: Band; name: string }) {
  const { t } = useTranslation("app");
  const p = band.people.find((x) => x.name === name);
  const step = useStep(project, name, p?.at ?? null);
  return (
    <>
      <b>{shownName(name)}</b>
      {step || t("office.isFree")}
    </>
  );
}

// ------------------------------------------------------------------------------------------------------ without 3D

const HEADS = 6;
/** One row of the threads, with the heads of their people, and all the others. */
function Row({ band, near, words, project }: Shown) {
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
                  onClick={() => person(p.name)}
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
              words(id)
            )}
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
