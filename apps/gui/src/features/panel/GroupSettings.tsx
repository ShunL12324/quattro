// Group settings, the side panel's 群设置 tab (「银雕」 design-next/work.js groupPanel +
// pages.js groupOverview): stacked form rows sharing the panel's left edge, auto-saved on change,
// a members summary opening the Group Overview in the main-area reader, and a danger zone for delete.
import type { ReactNode } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, GroupMark, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { errorText, type Group, isRemote, type Member } from "../../lib/api";
import { channelName } from "../../lib/im";
import { actions, EMPTY, useStore } from "../../lib/store";
import { mainOf } from "../../lib/threads";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { Help, Toggle } from "../../ui/Form";
import { Select } from "../../ui/Select";
import { Recruit } from "../members/Recruit";
import { Detail } from "./Detail";
import { GroupOverview } from "./GroupOverview";

/** A stacked setting row: label (+ "?"), control below, then inline error or quiet note. */
function Setting({
  label,
  help,
  note,
  error,
  children,
}: {
  label: string;
  help?: string;
  note?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="form-row">
      <span className="lbl">
        {label}
        {help && <Help label={label} text={help} />}
      </span>
      {children}
      {error ? (
        <small className="field-error" role="alert">
          {error}
        </small>
      ) : (
        note && <small className="help">{note}</small>
      )}
    </div>
  );
}

/** The switch for the project's threads. Turning it on waits for a copy of the data to be made first. */
function ThreadsSwitch({ group, threads }: { group: Group; threads: number }) {
  const { t } = useTranslation("panel");
  const api = useStore((s) => s.api)!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = !!group.threads;
  const turn = async (want: boolean) => {
    if (
      !want &&
      threads > 0 &&
      !(await confirmAction({
        title: t("settings.threadsOffTitle", { name: group.name }),
        body: t("settings.threadsOffBody", { count: threads }),
        action: t("settings.threadsOff"),
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      // (its event shows or hides them, and leaves a thread that was open)
      await api.updateGroup(group.id, { threads: want });
    } catch (e) {
      setError(t(want ? "settings.threadsOnFailed" : "settings.threadsOffFailed", { error: errorText(e) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="setting-row">
        <div className="stack">
          <b>{t("settings.threads")}</b>
          <small aria-live="polite">
            {busy && !on
              ? t("settings.threadsWait")
              : !on
                ? t("settings.threadsHint")
                : threads
                  ? t("settings.threadsCount", { count: threads })
                  : t("settings.threadsNone")}
          </small>
          {error && (
            <small className="field-error" role="alert">
              {error}
            </small>
          )}
        </div>
        <Toggle on={on} disabled={busy} label={t("settings.threads")} onChange={(want) => void turn(want)} />
      </div>
      {on && !threads && (
        <button type="button" className="btn mini threads-begin" onClick={() => actions.newThread(group.id)}>
          <Icon name="plus" size={14} />
          {t("settings.threadsBegin")}
        </button>
      )}
    </>
  );
}

/** The group's settings, inline in the side panel (saved as you change them). */
export function GroupSettings({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const api = useStore((s) => s.api)!;
  // (in a thread: its project's settings, which hold in all of them)
  const group = useStore((s) => s.groups.find((g) => g.id === mainOf(s.groups, groupId)));
  const threads = useStore((s) => s.groups.filter((g) => g.project === group?.id && !g.draft).length);
  const host = useStore((s) => (group?.host === undefined ? undefined : s.hosts.find((h) => h.id === group.host)));
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useForms(members);
  const channels = useStore((s) => s.im);
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [overview, setOverview] = useState(false);
  const [recruiting, setRecruiting] = useState(false);

  if (!group) return null;
  const deleted = threads ? t("settings.deleteBodyThreads", { count: threads }) : t("settings.deleteBody");
  // a paired computer's group: its folder, IM channel and deleting it stay with that computer
  const remote = isRemote(groupId);

  const save = (p: Parameters<typeof api.updateGroup>[1]) =>
    api.updateGroup(group.id, p).then(
      async () => {
        await actions.reload();
        return true;
      },
      (e) => {
        actions.fail(errorText(e));
        return false;
      },
    );

  const remove = async () => {
    if (
      !(await confirmAction({
        title: t("settings.deleteTitle", { name: group.name }),
        body: deleted,
        action: t("common:action.delete"),
        danger: true,
      }))
    )
      return;
    try {
      await api.deleteGroup(group.id);
      await actions.reload();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };

  return (
    <>
      <div className="group-settings">
        <Setting label={t("settings.name")}>
          <Field
            value={group.name}
            onSave={(v) => {
              const name = v.trim();
              return name ? save({ name }) : Promise.resolve(false);
            }}
          />
        </Setting>

        <Setting label={t("settings.cwd")} help={remote ? t("settings.cwdRemote") : t("settings.cwdHint")}>
          {remote ? (
            <div className="pset-static mono">{group.cwd}</div>
          ) : (
            <Field
              mono
              value={group.cwd}
              onSave={(v) => {
                const cwd = v.trim();
                return cwd ? save({ cwd }) : Promise.resolve(false);
              }}
            />
          )}
        </Setting>

        <Setting label={t("settings.chain")} help={t("settings.chainHint")} error={budgetError}>
          <Field
            num
            value={String(group.chain_budget)}
            validate={(v) => (/^\d+$/.test(v.trim()) ? null : t("settings.chainInvalid"))}
            onError={setBudgetError}
            onSave={(v) => save({ chain_budget: Number(v) })}
          />
        </Setting>

        {!remote && (
          <Setting label={t("settings.im")} help={t("settings.imHint")}>
            <Select
              label={t("settings.im")}
              value={group.im_channel ?? ""}
              onChange={(v) => void save({ im_channel: v || null })}
              items={[
                { id: "", label: t("settings.imNone") },
                ...channels.map((c) => ({
                  id: c.id,
                  label: channelName(c.id),
                  tag: c.logged_in && !c.stale ? undefined : t("settings.imLoggedOut"),
                })),
              ]}
            />
          </Setting>
        )}

        {/* (a paired computer's: switched there) */}
        {!remote && <ThreadsSwitch key={group.id} group={group} threads={threads} />}

        <div className="setting-row">
          <div className="stack">
            <b>{t("settings.members")}</b>
            <small>{t("settings.memberCount", { count: members.length })}</small>
          </div>
          <button type="button" className="btn mini" onClick={() => setOverview(true)}>
            {t("settings.overview")}
          </button>
        </div>

        {members.length > 0 && (
          <button type="button" className="group-members-btn" onClick={() => setOverview(true)}>
            <span className="group-members-faces">
              {members.slice(0, 6).map((m) => (
                <Avatar key={m.name} form={forms[m.name]} seed={m.name} size="sm" />
              ))}
            </span>
            <Icon name="chevron-right" size={14} />
          </button>
        )}

        {!remote && (
          <div className="danger-zone">
            <b>{t("settings.dangerZone")}</b>
            <small>{deleted}</small>
            <button type="button" className="btn mini danger" onClick={() => void remove()}>
              {t("settings.delete")}
            </button>
          </div>
        )}
      </div>

      {overview && (
        <Detail
          back={t("tabs.settings")}
          onBack={() => setOverview(false)}
          wide={false}
          className="group-reader"
          title={
            <span className="group-overview-head">
              <span className="group-emblem">
                <GroupMark id={group.id} />
              </span>
              <span className="stack">
                <span className="group-overview-name">{group.name}</span>
                <small className="group-overview-path">
                  {host ? `${host.name} · ${group.cwd}` : `${t("settings.localHost")} · ${group.cwd}`}
                </small>
              </span>
            </span>
          }
        >
          <GroupOverview groupId={groupId} remote={remote} onRecruit={() => setRecruiting(true)} />
        </Detail>
      )}

      {recruiting && <Recruit groupId={groupId} onClose={() => setRecruiting(false)} />}
    </>
  );
}
