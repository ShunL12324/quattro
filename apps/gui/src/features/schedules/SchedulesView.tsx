// All-projects Schedules view (Option A, #card-1459): shows every repeating schedule and timed
// wake-up grouped by project, with plain-words cadence, next run, last-run status, Stop action,
// click-to-jump to the owning thread, and active `--when` and `--watch` checks folded behind one
// quiet line at the bottom (never exposing raw command text or stdout).
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, GroupMark, Icon } from "../../design";
import {
  errorText,
  type Group,
  groupRef,
  type Paused,
  type RemoteHost,
  type Schedule,
  type WakeKind,
  wakeKind,
} from "../../lib/api";
import { fullTime, shownName } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { PaneState } from "../../ui/PaneState";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { formatCadence, formatCheckInterval, formatLastRun, formatNextRun, isProjectPaused } from "./formatSchedule";

type Place = "timed" | "checks";
/** Where each kind of wake-up stands: in the list by time, or folded with the checks. */
const PLACE: Record<WakeKind, Place> = { once: "timed", repeats: "timed", when: "checks", watch: "checks" };

const scheduleKey = (s: Schedule) => `${s.group_id}:${s.id}`;

interface ProjectBucket {
  projectId: number;
  projectName: string;
  hostName: string | null;
  offline: boolean;
  paused: boolean;
  items: Schedule[];
}

function groupSchedulesByProject(
  timed: Schedule[],
  groups: Group[],
  hosts: RemoteHost[],
  pause: Paused,
): ProjectBucket[] {
  const projectOrder = new Map<number, number>();
  groups.forEach((g, idx) => {
    if (g.project === undefined) projectOrder.set(g.id, idx);
  });
  const hostById = new Map(hosts.map((h) => [h.id, h]));
  const byProject = new Map<number, Schedule[]>();
  for (const s of timed) {
    const list = byProject.get(s.project_id);
    if (list) list.push(s);
    else byProject.set(s.project_id, [s]);
  }
  const list: ProjectBucket[] = [];
  for (const [projectId, items] of byProject) {
    items.sort((a, b) => {
      const ta = a.due_at ? Date.parse(a.due_at) : Number.MAX_SAFE_INTEGER;
      const tb = b.due_at ? Date.parse(b.due_at) : Number.MAX_SAFE_INTEGER;
      return ta - tb || a.id - b.id;
    });
    const projGroup = groups.find((g) => g.id === projectId);
    const { host: hostId } = groupRef(projectId);
    const host = hostId === null ? undefined : hostById.get(hostId);
    list.push({
      projectId,
      projectName: projGroup?.name || items[0].project_name,
      hostName: host?.name ?? null,
      offline: host !== undefined && host.state !== "online",
      paused: isProjectPaused(projectId, pause),
      items,
    });
  }
  list.sort((a, b) => {
    const oa = projectOrder.get(a.projectId) ?? Number.MAX_SAFE_INTEGER;
    const ob = projectOrder.get(b.projectId) ?? Number.MAX_SAFE_INTEGER;
    return oa - ob || a.projectName.localeCompare(b.projectName);
  });
  return list;
}

export function SchedulesView() {
  const { t } = useTranslation(["app", "common"]);
  const schedules = useStore((s) => s.schedules);
  const loaded = useStore((s) => s.schedulesLoaded);
  const groups = useStore((s) => s.groups);
  const members = useStore((s) => s.members);
  const pause = useStore((s) => s.pause);
  const hosts = useStore((s) => s.hosts);

  const [now, setNow] = useState(() => Date.now());
  const [checksOpen, setChecksOpen] = useState(false);
  const [stopping, setStopping] = useState<Set<string>>(() => new Set());
  const [stopErr, setStopErr] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const { timed, checks } = useMemo(() => {
    const lists: Record<Place, Schedule[]> = { timed: [], checks: [] };
    for (const s of schedules) lists[PLACE[wakeKind(s)]].push(s);
    return lists;
  }, [schedules]);

  const buckets = useMemo(() => groupSchedulesByProject(timed, groups, hosts, pause), [timed, groups, hosts, pause]);

  const memberFigure = (s: Schedule) =>
    members[s.group_id]?.find((m) => m.name === s.member)?.figure ??
    members[s.project_id]?.find((m) => m.name === s.member)?.figure;

  const isHostOffline = (groupId: number) => {
    const { host: hostId } = groupRef(groupId);
    if (hostId === null) return false;
    const host = hosts.find((h) => h.id === hostId);
    return host !== undefined && host.state !== "online";
  };

  const handleStop = async (s: Schedule) => {
    const key = scheduleKey(s);
    if (stopping.has(key)) return;
    const name = s.note.trim() || s.thread_title || t("threads.frontDesk");
    const ok = await confirmAction({
      title: t("schedules.stopTitle"),
      body: t("schedules.stopBody", { name }),
      action: t("schedules.stop"),
      danger: true,
    });
    if (!ok) return;
    setStopErr(null);
    setStopping((prev) => new Set(prev).add(key));
    try {
      await actions.stopSchedule(s.group_id, s.id);
    } catch (err) {
      setStopErr(t("schedules.stopFailed", { error: errorText(err) }));
    } finally {
      setStopping((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  return (
    <section className="main-card schedules-pane plane" aria-label={t("schedules.title")}>
      <header className="group-head" data-tauri-drag-region>
        <div className="heading-in" data-tauri-drag-region>
          <h2>{t("schedules.title")}</h2>
          {timed.length > 0 && <span className="sched-head-count">{timed.length}</span>}
        </div>
      </header>

      <div className="schedules-body">
        <div className="schedules-inner">
          {stopErr && (
            <div className="sched-error" role="alert">
              <Icon name="warning" size={16} />
              <span className="fill">{stopErr}</span>
              <button
                type="button"
                className="tool mini"
                aria-label={t("common:action.close")}
                onClick={() => setStopErr(null)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          )}

          {!loaded ? (
            <PaneState text={t("schedules.loading")} loading />
          ) : buckets.length === 0 ? (
            <div className="sched-empty" role="status">
              <p className="sched-empty-title">{t("schedules.emptyTitle")}</p>
              <p className="sched-empty-body">{t("schedules.emptyBody")}</p>
            </div>
          ) : (
            <>
              <div className="sched-col-head" aria-hidden="true">
                <span>{t("schedules.col.schedule")}</span>
                <span>{t("schedules.col.next")}</span>
                <span>{t("schedules.col.lastRun")}</span>
                <span />
              </div>

              {buckets.map((bucket) => (
                <ScheduleGroupSection
                  key={bucket.projectId}
                  bucket={bucket}
                  now={now}
                  stopping={stopping}
                  memberFigure={memberFigure}
                  onStop={handleStop}
                />
              ))}
            </>
          )}

          {checks.length > 0 && (
            <ConditionChecksSection
              checks={checks}
              open={checksOpen}
              onToggle={() => setChecksOpen((v) => !v)}
              stopping={stopping}
              memberFigure={memberFigure}
              isHostOffline={isHostOffline}
              onStop={handleStop}
            />
          )}
        </div>
      </div>
    </section>
  );
}

function ScheduleGroupSection({
  bucket,
  now,
  stopping,
  memberFigure,
  onStop,
}: {
  bucket: ProjectBucket;
  now: number;
  stopping: Set<string>;
  memberFigure: (s: Schedule) => string | undefined;
  onStop: (s: Schedule) => Promise<void>;
}) {
  const { t } = useTranslation("app");
  return (
    <section className={`sched-group${bucket.paused ? " is-paused" : ""}`} aria-label={bucket.projectName}>
      <div className="sched-group-head">
        <GroupMark id={bucket.projectId} />
        <span className="sched-group-name clip">{bucket.projectName}</span>
        <span className="sched-group-count">{bucket.items.length}</span>
        {bucket.hostName && <span className="sched-tag">{bucket.hostName}</span>}
        {bucket.offline && <span className="sched-tag">{t("rail.hostState.offline")}</span>}
        {bucket.paused && <span className="sched-tag is-paused">{t("schedules.paused")}</span>}
      </div>

      <div className="sched-list">
        {bucket.items.map((s) => (
          <ScheduleRow
            key={scheduleKey(s)}
            schedule={s}
            now={now}
            paused={bucket.paused}
            offline={bucket.offline}
            busy={stopping.has(scheduleKey(s))}
            figure={memberFigure(s)}
            onStop={onStop}
          />
        ))}
      </div>
    </section>
  );
}

function ScheduleRow({
  schedule: s,
  now,
  paused,
  offline,
  busy,
  figure,
  onStop,
}: {
  schedule: Schedule;
  now: number;
  paused: boolean;
  offline: boolean;
  busy: boolean;
  figure: string | undefined;
  onStop: (s: Schedule) => Promise<void>;
}) {
  const { t } = useTranslation("app");
  const threadLabel = s.thread_title || t("threads.frontDesk");
  const cadence = formatCadence(s.repeat);
  const next = s.due_at ? formatNextRun(s.due_at, now, paused) : null;
  const last = formatLastRun(s, now);

  const rowDetail = last.tone === "failed" || !!s.last_skipped_at ? last.detail : undefined;

  return (
    <div className="sched-row">
      <button
        type="button"
        className="sched-open"
        aria-label={`${s.note} · ${t("schedules.openThread", { thread: threadLabel })}`}
        {...tip(rowDetail)}
        onClick={() => void actions.open(s.group_id)}
      >
        <span className="sched-main">
          <span className="sched-note clip" {...tip(s.note, { clipped: true })}>
            {s.note}
          </span>
          <span className="sched-meta">
            <Avatar form={figure} seed={s.member} size="sm" />
            <span className="sched-member">{shownName(s.member)}</span>
            <span className="sched-sep" aria-hidden="true">
              ·
            </span>
            <span className="sched-thread clip">{threadLabel}</span>
          </span>
        </span>

        <span className="sched-when">
          <span
            className={`sched-next${next?.overdue ? " is-overdue" : ""}`}
            {...(s.due_at ? tip(fullTime(s.due_at)) : {})}
          >
            <span className="sched-field-label">{t("schedules.field.next")}</span>
            <span className="sched-next-value clip">{next?.text ?? "—"}</span>
          </span>
          <span className="sched-cadence clip" {...tip(cadence, { clipped: true })}>
            {cadence}
          </span>
        </span>

        <span
          className={`sched-last is-${last.tone}`}
          {...(last.detail ? tip(last.detail) : tip(last.text, { clipped: true }))}
        >
          <span className="sched-field-label">{t("schedules.field.lastRun")}</span>
          <span className="sched-last-value">
            {(last.tone === "running" || last.tone === "failed") && <span className="sched-dot" aria-hidden="true" />}
            <span className={last.tone === "failed" ? "sched-last-text" : "sched-last-text clip"}>{last.text}</span>
          </span>
        </span>
      </button>

      <button
        type="button"
        className="btn mini sched-stop"
        disabled={busy || offline}
        aria-label={`${t("schedules.stop")} ${s.note}`}
        onClick={() => void onStop(s)}
      >
        {busy ? t("schedules.stopping") : t("schedules.stop")}
      </button>
    </div>
  );
}

function ConditionChecksSection({
  checks,
  open,
  onToggle,
  stopping,
  memberFigure,
  isHostOffline,
  onStop,
}: {
  checks: Schedule[];
  open: boolean;
  onToggle: () => void;
  stopping: Set<string>;
  memberFigure: (s: Schedule) => string | undefined;
  isHostOffline: (groupId: number) => boolean;
  onStop: (s: Schedule) => Promise<void>;
}) {
  const { t } = useTranslation("app");
  return (
    <section className="sched-checks" aria-label={t("schedules.checksHeading")}>
      <QuietLine open={open} count={checks.length} onClick={onToggle}>
        {t("schedules.checksHeading")}
      </QuietLine>
      <Unfold open={open}>
        <div className="sched-check-list">
          {checks.map((s) => {
            const key = scheduleKey(s);
            const busy = stopping.has(key);
            const offline = isHostOffline(s.group_id);
            const threadLabel = s.thread_title || t("threads.frontDesk");
            const freq = formatCheckInterval(s.every, s.checks);
            return (
              <div key={key} className="sched-row sched-check-row">
                <button
                  type="button"
                  className="sched-open sched-check-open"
                  aria-label={`${s.note} · ${t("schedules.openThread", { thread: threadLabel })}`}
                  onClick={() => void actions.open(s.group_id)}
                >
                  <span className="sched-main">
                    <span className="sched-note clip" {...tip(s.note, { clipped: true })}>
                      {s.note}
                    </span>
                    <span className="sched-meta">
                      <Avatar form={memberFigure(s)} seed={s.member} size="sm" />
                      <span className="sched-member">{shownName(s.member)}</span>
                      <span className="sched-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className="sched-thread clip">{s.project_name}</span>
                      <span className="sched-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className="sched-thread clip">{threadLabel}</span>
                    </span>
                  </span>

                  <span
                    className="sched-check-freq clip"
                    {...(s.last_at ? tip(fullTime(s.last_at)) : tip(freq, { clipped: true }))}
                  >
                    {freq}
                  </span>
                </button>

                <button
                  type="button"
                  className="btn mini sched-stop"
                  disabled={busy || offline}
                  aria-label={`${t("schedules.stop")} ${s.note}`}
                  onClick={() => void onStop(s)}
                >
                  {busy ? t("schedules.stopping") : t("schedules.stop")}
                </button>
              </div>
            );
          })}
        </div>
      </Unfold>
    </section>
  );
}
