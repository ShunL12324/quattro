// The steps of a thread in the new look's panel: under way with who does what, to do, and the finished ones folded
// with what each has to show for itself.
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card, type Member, type Proof } from "../../lib/api";
import { cardIndex, stepsAtHand, subtasks } from "../../lib/cards";
import { shownName } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { Since } from "../../ui/Since";
import { Unfold } from "../../ui/Unfold";
import { currentAction, useLiveRun } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { usePart } from "../tasks/usePart";
import { About } from "./About";
import { type ChangedFile } from "./changedFiles";
import { stepsOf, useFold } from "./folds";
import { Fold, type Mark, Part, Ring, Row, Sep } from "./parts";

/** Rows drawn at a time in a list that can be long. */
const PAGE = 30;
/** How long a step done just now stays where it was, with its check (design: 700 ms), before it folds away. */
const REST_MS = 700;
const GONE_MS = 1000;

/** Stands in for the member of a step nobody has. */
const NOBODY = { name: "", status: "idle", activity: "" } as Member;

/** The cards of a list as rows: a subtask lies under its card where that is in the list too. */
const tops = (list: Card[]) => {
  const ids = new Set(list.map((c) => c.id));
  return list.filter((c) => !(c.parent && ids.has(c.parent)));
};

export function Who({ groupId, name, form }: { groupId: number; name: string; form?: string }) {
  return (
    <>
      <Avatar form={form} seed={`${groupId}:${name}`} size="sm" />
      <span className="rp-who">{shownName(name)}</span>
    </>
  );
}

/** Steps that were done a moment ago, while this was shown. */
function useJustDone(cards: Card[]) {
  const [before, setBefore] = useState(cards);
  const [just, setJust] = useState<ReadonlyMap<number, "check" | "gone">>(new Map());
  if (before !== cards) {
    setBefore(cards);
    const had = cardIndex(before);
    const now = cards.filter((c) => c.status === "done" && had.get(c.id)?.status === "doing");
    if (now.length) setJust(new Map([...just, ...now.map((c) => [c.id, "check"] as const)]));
  }
  useEffect(() => {
    if (!just.size) return;
    const checked = [...just.values()].includes("check");
    const timer = window.setTimeout(
      () => setJust(checked ? new Map([...just.keys()].map((id) => [id, "gone"])) : new Map()),
      checked ? REST_MS : GONE_MS - REST_MS,
    );
    return () => window.clearTimeout(timer);
  }, [just]);
  return just;
}

/** What is under way and what comes next, each with its open subtasks under it. */
export function OpenSteps({
  groupId,
  cards,
  forms,
  filesOf,
  fileRow,
}: {
  groupId: number;
  cards: Card[];
  forms: Record<string, string>;
  filesOf?: (card: number) => ChangedFile[] | undefined;
  fileRow?: (f: ChangedFile) => ReactNode;
}) {
  const { t } = useTranslation("panel");
  const just = useJustDone(cards);
  const index = cardIndex(cards);
  const live = tops(cards.filter((c) => c.status === "doing" || just.has(c.id))).sort((a, b) => b.id - a.id);
  const under = new Set(live.map((c) => c.id));
  // (what is still to do in a card under way is listed under that card)
  const next = tops(cards.filter((c) => c.status === "todo")).filter((c) => !(c.parent && under.has(c.parent)));
  const [shownLive, moreLive] = usePart(live, PAGE);
  const [shownNext, moreNext] = usePart(next, PAGE);
  const step = (c: Card): ReactNode => {
    const kids = subtasks(c, cards);
    const open = kids.filter((k) => k.status !== "done" || just.has(k.id));
    return (
      <Unfold key={c.id} open={just.get(c.id) !== "gone"}>
        <StepRow
          groupId={groupId}
          card={c}
          form={c.assignee ? forms[c.assignee] : undefined}
          part={kids.length ? (kids.length - kids.filter((k) => k.status !== "done").length) / kids.length : undefined}
          waits={(c.waiting_on ?? []).map((id) => index.get(id)?.title ?? `#${id}`)}
          done={just.has(c.id)}
          files={fileRow && filesOf?.(c.id)?.map(fileRow)}
        />
        {open.length > 0 && <div className="rp-children">{open.map(step)}</div>}
      </Unfold>
    );
  };
  return (
    <>
      {live.length > 0 && (
        <Part name="live" label={t("thread.live")} count={live.filter((c) => c.status !== "done").length || undefined}>
          {shownLive.map(step)}
          {moreLive}
        </Part>
      )}
      {next.length > 0 && (
        <Part name="next" label={t("thread.next")} count={next.length}>
          {shownNext.map(step)}
          {moreNext}
        </Part>
      )}
    </>
  );
}

function StepRow({
  groupId,
  card: c,
  form,
  part,
  waits,
  done,
  files,
}: {
  groupId: number;
  card: Card;
  form?: string;
  part?: number;
  waits: string[];
  done: boolean;
  /** The rows of what it changed so far; undefined where nothing says so. */
  files?: ReactNode[];
}) {
  const { t } = useTranslation(["panel", "tasks", "common"]);
  const [open, toggle] = useFold(`${groupId}/step-${c.id}`);
  const current = useStore((s) => s.taskDetail === c.id);
  const member = useStore((s) => s.members[groupId]?.find((m) => m.name === c.assignee));
  const { run } = useLiveRun(groupId, member ?? NOBODY, false);
  // (a run that names no step is on the only one its member has)
  const only = useStore((s) => {
    const own = s.cards[groupId]?.filter((x) => x.status === "doing" && x.assignee === c.assignee) ?? [];
    return run && own.length === 1 ? own[0].id : undefined;
  });
  const works =
    !!run && !done && c.status === "doing" && member?.status === "working" && (run.card_id ?? only) === c.id;
  const asks = c.flags.includes("needs") || (c.open?.kind === "question" && member?.waiting?.kind === "boss");
  // (its member's last turn ended in an error)
  const failed = useStore(
    (s) => member?.status === "error" && stepsAtHand(s.cards[groupId] ?? EMPTY, member.name).some((x) => x.id === c.id),
  );
  const stuck = failed || c.flags.includes("blocked") || c.open?.kind === "problem";
  const mark: Mark = done
    ? "done"
    : asks
      ? "asks"
      : stuck
        ? "failed"
        : waits.length || (c.status === "doing" && c.open)
          ? "waits"
          : c.status === "doing"
            ? "works"
            : "next";
  const said = done ? null : asks ? (
    t("thread.state.asks")
  ) : works ? (
    <ActionLine action={currentAction(member)} live />
  ) : waits.length ? (
    t("thread.waitsOn", { what: waits.join(t("common:listSeparator")) })
  ) : failed ? (
    t("thread.state.failed")
  ) : stuck ? (
    c.flags.includes("blocked") ? (
      t("common:flag.blocked")
    ) : (
      t("tasks:open.problem")
    )
  ) : c.open ? (
    t(`tasks:open.${c.open.kind}`)
  ) : null;
  const begun = c.status !== "todo";
  const row = (
    <Row
      mark={<Ring mark={mark} part={part} just={done} />}
      title={c.title}
      className={`${c.status === "todo" ? "is-next" : ""} ${done ? "is-finishing" : asks ? "is-ask" : stuck ? "is-stuck" : ""}`}
      sub={
        (c.assignee || said) && (
          <>
            {c.assignee && <Who groupId={groupId} name={c.assignee} form={form} />}
            {c.assignee && said && <Sep />}
            {said && <span className="rp-doing">{said}</span>}
          </>
        )
      }
      end={works ? <Since at={run.started_at} /> : undefined}
      expanded={begun ? open : undefined}
      current={current}
      // (one not begun has a page only where something is written there)
      onClick={begun ? toggle : c.body ? () => actions.openCard(c.id) : undefined}
    />
  );
  if (!begun) return row;
  return (
    <div className="rp-fold rp-livestep">
      {row}
      <Unfold open={open}>
        <div className="rp-proof">
          <dl>
            {files && (
              <>
                <dt>{t("thread.changed")}</dt>
                <dd>{files.length ? files : <span className="none">{t("thread.noFiles")}</span>}</dd>
              </>
            )}
            <About groupId={groupId} card={c.id} />
          </dl>
          <button type="button" className="rp-link rp-open" onClick={() => actions.openCard(c.id)}>
            {t("thread.openStep")}
          </button>
        </div>
      </Unfold>
    </div>
  );
}

/** The finished steps, folded: the newest first. */
export function DoneSteps({
  groupId,
  cards,
  forms,
  proofs,
  filesOf,
  fileRow,
}: {
  groupId: number;
  cards: Card[];
  forms: Record<string, string>;
  proofs: Proof[] | null;
  filesOf: (card: number) => ChangedFile[] | undefined;
  fileRow: (f: ChangedFile) => ReactNode;
}) {
  const { t } = useTranslation("panel");
  const done = stepsOf(cards)
    .filter((c) => c.status === "done")
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id);
  const [seen, setSeen] = useState(done.length);
  const [just, setJust] = useState(false);
  if (seen !== done.length) {
    setSeen(done.length);
    setJust(done.length > seen);
  }
  if (!done.length) return null;
  return (
    <Part name="steps">
      <Fold
        key={just ? done.length : 0}
        id={`${groupId}/done`}
        mark={<Ring mark="done" />}
        label={t("thread.finished", { count: done.length })}
        just={just}
      >
        <DoneList>
          {done.map((c) => (
            <DoneRow
              key={c.id}
              groupId={groupId}
              card={c}
              form={c.assignee ? forms[c.assignee] : undefined}
              proof={proofs?.find((p) => p.card === c.id)}
              files={filesOf(c.id)}
              fileRow={fileRow}
            />
          ))}
        </DoneList>
      </Fold>
    </Part>
  );
}

/** (a component of its own: how much of the list is drawn begins again when it is unfolded) */
function DoneList({ children }: { children: ReactNode[] }) {
  const [shown, more] = usePart(children, PAGE);
  return (
    <>
      {shown}
      {more}
    </>
  );
}

function DoneRow({
  groupId,
  card: c,
  form,
  proof,
  files,
  fileRow,
}: {
  groupId: number;
  card: Card;
  form?: string;
  proof?: Proof;
  files?: ChangedFile[];
  fileRow: (f: ChangedFile) => ReactNode;
}) {
  const { t } = useTranslation("panel");
  const [open, toggle] = useFold(`${groupId}/step-${c.id}`);
  const current = useStore((s) => s.taskDetail === c.id);
  const passed = proof?.checks.filter((x) => x.code === 0).length ?? 0;
  const told = !!files || !!proof;
  const said = [
    files?.length ? t("thread.files", { count: files.length }) : "",
    passed ? t("thread.passed", { count: passed }) : "",
  ].filter(Boolean);
  const row = (
    <Row
      mark={<Ring mark="done" />}
      title={c.title}
      className="is-done"
      expanded={told ? open : undefined}
      current={current}
      sub={
        (c.assignee || said.length > 0) && (
          <>
            {c.assignee && <Who groupId={groupId} name={c.assignee} form={form} />}
            {said.map((x, i) => (
              <span key={x} className="rp-doing">
                {(i > 0 || c.assignee) && <Sep />} {x}
              </span>
            ))}
          </>
        )
      }
      // nothing is known of an old step: its page says what it was
      onClick={told ? toggle : () => actions.openCard(c.id)}
    />
  );
  if (!told) return row;
  return (
    <div className="rp-fold rp-donestep">
      {row}
      <Unfold open={open}>
        <div className="rp-proof">
          <dl>
            {files && (
              <>
                <dt>{t("thread.changed")}</dt>
                <dd>{files.length ? files.map(fileRow) : <span className="none">{t("thread.noFiles")}</span>}</dd>
              </>
            )}
            {!!proof?.checks.length && (
              <>
                <dt>{t("thread.checks")}</dt>
                <dd>
                  <Checks proofs={[proof]} />
                </dd>
              </>
            )}
          </dl>
          <button type="button" className="rp-link rp-open" onClick={() => actions.openCard(c.id)}>
            {t("thread.openStep")}
          </button>
        </div>
      </Unfold>
    </div>
  );
}

/** The checks behind the work, each once as it ended last. */
export function Checks({ proofs, className }: { proofs: Proof[]; className?: string }) {
  const { t } = useTranslation("panel");
  const last = new Map<string, Proof["checks"][number]>();
  for (const x of proofs.flatMap((p) => p.checks).sort((a, b) => b.at - a.at))
    if (!last.has(x.what)) last.set(x.what, x);
  return (
    <ul className={className}>
      {[...last.values()].map((x) => (
        <li key={x.what} className={x.code === 0 ? "ok" : "failed"}>
          <Icon name={x.code === 0 ? "check" : "warning"} size={14} />
          <span>{x.code === 0 ? x.what : t("thread.checkFailed", { check: x.what })}</span>
        </li>
      ))}
    </ul>
  );
}
