// What the thread's map shows, out of what is known of its tasks (work/model.ts): only facts, a missing one is left out.
import type { TFunction } from "i18next";

import type { Action, Group } from "../../lib/api";
import { namedWhen, shownName } from "../../lib/format";
import type { Doing, MapGoal, MapPerson, MapStep, MapTask, TaskState } from "../glassmap/contract";
import { type Job, line, type Now, type One, personKey, type Zone } from "../work/model";

type T = TFunction<"app">;
type People = Zone["people"];

const STATES: Record<Job["state"], TaskState> = {
  ...{ "": "later", done: "done", run: "running", handed: "running" },
  ...{ question: "running", ask: "waiting", bad: "stuck" },
};

const WORKING: Record<Action["kind"], Doing> = {
  ...{ read: "read", edit: "write", write: "write" },
  ...{ run: "run", tool: "run", search: "search", web: "search", think: "think" },
};

const STILL: Record<Exclude<One["does"], "work">, Doing> = { wait: "wait", stuck: "stuck", ask: "ask", free: "rest" };

/** Whoever does something stands before who waits, and those before who rests. */
const FIRST: One["does"][] = ["work", "ask", "stuck", "wait", "free"];

const doingOf = (one: One, now: Now | undefined): Doing =>
  one.does === "work" ? (now?.kind ? WORKING[now.kind] : "think") : STILL[one.does];

/** The points on the way. The first open one is worked on, as long as somebody is at the task. */
function stepsOf(job: Job, state: TaskState): MapStep[] {
  const points = job.checkpoints ?? [];
  const next = points.findIndex((p) => !p.done);
  const at = state === "done" || state === "later" || job.state === "handed" ? -1 : next;
  return points.map(({ text, done }, i) => ({ text, state: done ? "done" : i === at ? "now" : "todo" }));
}

/** One line: what is asked, why it stands still, or who does what. */
function statusOf(job: Job, state: TaskState, people: People, nowOf: (one: One) => Now | undefined, t: T): string {
  if (state === "done" || state === "later") return "";
  if (state === "failed") return job.says || t("glassmap.failed");
  if (state === "stuck") return job.says || t("glassmap.stuck");
  if (job.state === "ask") return job.says;
  if (job.state === "question") return job.says && t("threads.line", { who: shownName(job.who), text: job.says });
  if (job.state === "handed") return t("glassmap.handed");
  const busy = people.find((p) => p.one.does === "work") ?? people.find((p) => p.one.does === "wait");
  if (!busy) return t("glassmap.nobody");
  const who = shownName(busy.one.name);
  const now = nowOf(busy.one);
  if (busy.one.does === "work") return t(`glassmap.at.${now?.deed ?? "it"}`, { who });
  return now?.words ? t("glassmap.does", { who, what: now.words }) : t("glassmap.waits", { who });
}

export function mapTasksOf(zone: Zone, now: Record<string, Now>, t: T): MapTask[] {
  const nowOf = (one: One) => now[personKey(zone.id, one.name)];
  return zone.steps.map((job) => {
    const state = job.member === "broke" ? "failed" : STATES[job.state];
    const there = zone.people
      .filter((p) => p.at === job.id)
      .sort((a, b) => FIRST.indexOf(a.one.does) - FIRST.indexOf(b.one.does));
    const statusText = statusOf(job, state, there, nowOf, t);
    const people = there.map(({ one }): MapPerson => ({
      id: one.name,
      name: shownName(one.name),
      figure: one.figure,
      doing: doingOf(one, nowOf(one)),
    }));
    return {
      ...{ id: job.id, title: job.title || t("glassmap.question"), state, people },
      ...(statusText && { statusText }),
      ...{ steps: stepsOf(job, state), after: job.after },
    };
  });
}

/** What the thread is for, and what came of it once every task is finished. Nobody wrote it down: none. */
export function mapGoalOf(
  zone: Pick<Zone, "goal" | "done" | "total" | "steps">,
  group: Group | undefined,
  t: T,
): MapGoal | null {
  const { goal, done, total } = zone;
  if (!goal) return null;
  if (!total || done < total) return { title: goal, done, total };
  const last = zone.steps.reduce<Job | undefined>(
    (a, b) => (b.finished && b.finished > (a?.finished ?? "") ? b : a),
    undefined,
  );
  const came = line(group?.result ?? group?.work?.reached?.text ?? "") || last?.result;
  const when = last?.finished ? namedWhen(last.finished) : "";
  return { title: goal, done, total, result: { sentence: came || t("glassmap.allDone"), when } };
}
