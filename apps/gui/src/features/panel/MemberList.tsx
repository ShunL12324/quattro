// The members, one row each (design/js/pages/team.js members()): portrait, name, and role or what is
// unusual. A working member's row reads its current action and the turn's counters, and unfolds (one
// at a time) into the turn's usage, latest steps and its controls. An idle member that ended its turn
// waiting for something (a wake-up, a card, a program it started) reads what it waits for instead of its role.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { reduced } from "../../design/motion";
import i18n from "../../i18n";
import { errorText, type Member, type Run, type Waiting } from "../../lib/api";
import { roleLabel, timeAgo } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { Actions } from "../../ui/Actions";
import { useNow } from "../chat/runs";
import { currentAction, useDuration, useLiveRun, useRunSeconds } from "../runs/format";
import { NowLine, Progress, Roll } from "../runs/RunParts";

export function MemberList({
  groupId,
  members,
  forms,
  onAdd,
}: {
  groupId: number;
  members: Member[];
  forms: Record<string, string>;
  onAdd: () => void;
}) {
  const { t } = useTranslation("members");
  const [open, setOpen] = useState<string | null>(null);
  const list = useRef<HTMLElement>(null);
  const working = members.filter((m) => m.status === "working").length;
  const waiting = members.filter(waitingOf).length;
  // the scroll fades: at the top once scrolled, at the bottom while there is more
  const edges = () => {
    const el = list.current;
    if (!el) return;
    el.classList.toggle("scrolled", el.scrollTop > 1);
    el.classList.toggle("more", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const watch = new ResizeObserver(edges);
    watch.observe(el);
    for (const row of el.children) watch.observe(row);
    return () => watch.disconnect();
  }, [members, open]);
  return (
    <>
      {/* the title stays in view; only the rows below it scroll */}
      <div className="section-title">
        <div className="section-caption">
          <h3 title={t("list.count", { count: members.length })}>{t("list.title")}</h3>
          <small className="fill">
            {[
              working > 0 && t("list.working", { count: working }),
              waiting > 0 && t("list.waiting", { count: waiting }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </div>
        <button className="tool mini" title={t("list.add")} aria-label={t("list.add")} onClick={onAdd}>
          <Icon name="plus" size={15} />
        </button>
      </div>
      <section ref={list} className="team-list" aria-label={t("list.title")} onScroll={edges}>
        {members.map((m) => (
          <MemberRow
            key={m.id}
            groupId={groupId}
            m={m}
            form={forms[m.name]}
            open={open === m.name}
            onToggle={() => setOpen((cur) => (cur === m.name ? null : m.name))}
          />
        ))}
      </section>
    </>
  );
}

function MemberRow({
  groupId,
  m,
  form,
  open,
  onToggle,
}: {
  groupId: number;
  m: Member;
  form?: string;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const api = useStore((s) => s.api)!;
  const working = m.status === "working";
  const waiting = waitingOf(m);
  const { run, recent } = useLiveRun(groupId, m, open);
  // a working member whose turn is known unfolds; any other row opens the member's page
  const live = working && run !== undefined;
  const shown = live && open;
  const row = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const el = row.current;
    if (!shown || !el) return;
    fit(el);
    // the card is fitted again when the window, the panel or the card's content changes size
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit(el, false));
    };
    const watch = new ResizeObserver(refit);
    const panel = el.closest(".panel");
    if (panel) watch.observe(panel);
    for (const part of el.querySelectorAll(".progress > *")) watch.observe(part);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  }, [shown]);
  const act = async (a: "stop" | "retry") => {
    setBusy(true);
    try {
      await api.memberAction(groupId, m.name, a);
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const role = roleLabel(m);
  const current = currentAction(m);
  const special =
    m.status === "error" ? (
      <span className="alert">
        <Icon name="warning" size={14} />
        {t("list.error")}
      </span>
    ) : m.status === "stopped" ? (
      t("list.stopped")
    ) : working && !live ? (
      t("chat:run.preparing")
    ) : null;
  // the lead always says so; an idle member's role shows on hover and focus
  const identity = m.is_lead ? (
    <small>{t("common:role.lead")}</small>
  ) : m.status === "idle" && !waiting && role ? (
    <small className="idle-role clip fill">{role}</small>
  ) : null;
  return (
    <article
      ref={row}
      className={`member ${working ? "working" : ""} ${waiting ? "waiting" : ""} ${shown ? "open" : ""}`}
      data-status={live ? "live" : m.status}
    >
      <button
        type="button"
        className="member-summary"
        title={[m.name, role, waiting && waitingText(waiting)].filter(Boolean).join(" · ")}
        aria-description={role || undefined}
        aria-expanded={live ? shown : undefined}
        onClick={live ? onToggle : () => actions.setView("member", m.name)}
      >
        <span className="portrait">
          <Avatar form={form} size="md" />
        </span>
        <span className="member-text">
          <span className="member-line">
            <b className="clip">{m.name}</b>
            {identity}
            {live && shown && <small>{t("chat:run.steps", { count: run.steps })}</small>}
            {live ? (
              <RunTime run={run} />
            ) : waiting ? (
              <WaitedTime w={waiting} />
            ) : (
              special && <span className="meta">{special}</span>
            )}
          </span>
          {live ? (
            <span className="member-line">
              <NowLine action={current} now={shown} />
              <span className="fold">
                <Icon name="chevron-down" size={14} />
              </span>
            </span>
          ) : (
            waiting && <WaitingFor w={waiting} />
          )}
        </span>
      </button>
      {live && (
        <div className="unfold" inert={!shown}>
          <div>
            <div className="member-body">
              <Progress
                m={m}
                run={run}
                recent={recent}
                current={current}
                onResize={() => row.current && fit(row.current)}
              />
              <div className="member-tools">
                <Actions
                  label={t("live.actions")}
                  items={[
                    {
                      id: "profile",
                      label: t("live.profile"),
                      icon: "person",
                      key: "D",
                      onSelect: () => actions.setView("member", m.name),
                    },
                    {
                      id: "log",
                      label: t("live.log"),
                      icon: "terminal",
                      key: "L",
                      onSelect: () => actions.showMemberLog(m.name),
                    },
                  ]}
                />
                <span className="fill" />
                <button type="button" className="btn mini" disabled={busy} onClick={() => void act("stop")}>
                  <Icon name="stop" size={14} />
                  {t("live.stop")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {m.status === "error" && (
        <button type="button" className="btn mini" disabled={busy} onClick={() => void act("retry")}>
          <Icon name="retry" size={14} />
          {t("common:action.retry")}
        </button>
      )}
    </article>
  );
}

/** What a member waits for while idle; null otherwise. */
const waitingOf = (m: Member) => (m.status === "idle" && m.waiting) || null;

const WAIT_ICON: Record<Waiting["kind"], string> = {
  wakeup: "wake",
  card: "clock",
  process: "process",
  review: "stage-review",
  boss: "beacon",
};

/** "等待：cargo build", "等 #196：<title>", "等负责人审核 #105", "待你决定 #111" (no number without a card). */
function waitingText(w: Waiting) {
  const n = w.card !== null ? ` #${w.card}` : "";
  if (w.kind === "review") return i18n.t("members:waiting.review") + n;
  if (w.kind === "boss") return i18n.t("members:waiting.boss") + n;
  if (w.kind === "card" && w.card !== null) return i18n.t("members:waiting.card", { card: w.card, what: w.what });
  return w.what ? i18n.t("members:waiting.other", { what: w.what }) : i18n.t("members:waiting.wakeup");
}

/** The waiting line: what it waits for, with the kind's icon. */
function WaitingFor({ w }: { w: Waiting }) {
  return (
    <span className={`waiting-for ${w.kind === "boss" ? "is-boss" : ""}`}>
      <Icon name={WAIT_ICON[w.kind] ?? "clock"} size={14} />
      <span className="clip">{waitingText(w)}</span>
    </span>
  );
}

/** Since when a member waits (a time wake-up: when it fires), on its first line. */
function WaitedTime({ w }: { w: Waiting }) {
  useNow(true, 15_000);
  const when = w.until ? timeAgo(w.until) : timeAgo(w.since);
  return when ? <time dateTime={w.until ?? w.since}>{when}</time> : null;
}

/** How long a working member's turn has run; it ticks. */
function RunTime({ run }: { run: Run }) {
  const duration = useDuration();
  return <Roll as="time" className="elapsed" value={duration(useRunSeconds(run))} />;
}

/** Fits the open card (design/js/interactions.js fitMember): room is kept for the fixed title, a
 *  neighbouring row and the tabs below; when the card's details exceed that, only its middle scrolls.
 *  The team surface may grow (`--team-cap`) and the list scrolls with the unfolding card. */
function fit(member: HTMLElement, follow = true) {
  const list = member.closest<HTMLElement>(".team-list");
  const surface = list?.parentElement;
  const panel = list?.closest<HTMLElement>(".panel");
  const title = surface?.querySelector<HTMLElement>(":scope > .section-title");
  const fold = member.querySelector<HTMLElement>(".unfold");
  const body = member.querySelector<HTMLElement>(".member-body");
  const progress = member.querySelector<HTMLElement>(".progress");
  if (!list || !surface || !panel || !title || !fold || !body || !progress) return;
  const header = title.offsetHeight + (parseFloat(getComputedStyle(title).marginTop) || 0);
  const style = getComputedStyle(list);
  const inset = parseFloat(style.paddingBlockStart) || 0;
  const bottom = parseFloat(style.paddingBlockEnd) || 0;
  const fade = parseFloat(style.getPropertyValue("--team-fade")) || 0;
  const rows = [...list.querySelectorAll<HTMLElement>(".member")];
  const stride = (row: HTMLElement) => row.querySelector<HTMLElement>(".member-summary")?.offsetHeight ?? 0;
  const before = rows.slice(0, rows.indexOf(member));
  const offset = inset + before.reduce((s, row) => s + stride(row), 0);
  const neighbour = before[before.length - 1] ?? rows[1];
  const reserve = neighbour ? stride(neighbour) : 0;
  // the list mostly keeps to 60% of the column, and leaves at least 180 px for the work area
  const limit = Math.floor(panel.clientHeight * 0.6);
  const available = panel.clientHeight - 180 - header;
  const fixed = stride(member) + body.offsetHeight - progress.offsetHeight;
  progress.style.maxHeight = `${Math.max(80, available - fixed - reserve - fade - bottom)}px`;
  const bodyHeight = body.offsetHeight;
  const height = stride(member) + bodyHeight;
  const cap = Math.min(available, Math.max(limit - header, height + reserve + fade + bottom));
  let start = 0;
  if (offset + height + bottom > cap) {
    start = offset;
    for (const row of before.reverse()) {
      if (offset - start + stride(row) + height + fade + bottom > cap) break;
      start -= stride(row);
    }
    start = Math.max(0, start - fade);
  }
  const next = before.length ? 0 : reserve;
  const visible = Math.min(cap, offset - start + height + next + bottom);
  surface.style.setProperty("--team-cap", `${header + visible}px`);
  if (!follow) {
    list.scrollTop = start;
    return;
  }
  // scroll with the expanding grid (an early scrollTo would clamp to the collapsed list's range);
  // closing the usage can shrink the surface after the fold stops, which moves the scroll limit
  const from = list.scrollTop;
  const initial = fold.offsetHeight;
  const moving = (el: HTMLElement, prop: string) =>
    !reduced() && el.getAnimations().some((a) => (a as CSSTransition).transitionProperty === prop);
  const align = () => {
    if (!member.isConnected || !member.classList.contains("open")) return;
    const folding = moving(fold, "grid-template-rows");
    const fraction = folding && bodyHeight > initial ? (fold.offsetHeight - initial) / (bodyHeight - initial) : 1;
    list.scrollTop = from + (start - from) * fraction;
    if (folding || moving(surface, "max-height")) requestAnimationFrame(align);
  };
  align();
}
