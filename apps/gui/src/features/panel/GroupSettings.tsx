// A project's settings, a page in the place of the chat: form rows on one left edge, saved as you change them, and
// deleting it at the end.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, isRemote } from "../../lib/api";
import { channelName } from "../../lib/im";
import { actions, useStore } from "../../lib/store";
import { mainOf } from "../../lib/threads";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { Help } from "../../ui/Form";
import { Select } from "../../ui/Select";
import { tip } from "../../ui/tooltip";

/** A stacked setting row: label (+ "?"), control below, then inline error or quiet note. */
function Setting({
  label,
  help,
  note,
  error,
  onEscape,
  children,
}: {
  label: string;
  help?: string;
  note?: string;
  error?: string | null;
  onEscape?: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className="form-row"
      onKeyDownCapture={
        onEscape
          ? (e) => {
              if (
                e.key !== "Escape" ||
                !(e.target instanceof HTMLInputElement) ||
                e.nativeEvent.isComposing ||
                e.nativeEvent.keyCode === 229
              )
                return;
              e.preventDefault();
              e.stopPropagation();
              onEscape();
            }
          : undefined
      }
    >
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

/** The group's settings, inline in the side panel (saved as you change them). */
export function GroupSettings({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const api = useStore((s) => s.api)!;
  // (in a thread: its project's settings, which hold in all of them)
  const group = useStore((s) => s.groups.find((g) => g.id === mainOf(s.groups, groupId)));
  const threads = useStore((s) => s.groups.filter((g) => g.project === group?.id && !g.draft).length);
  const channels = useStore((s) => s.im);
  const [nameErr, setNameErr] = useState<{ id: number; msg: string } | null>(null);
  const [cwdErr, setCwdErr] = useState<{ id: number; msg: string } | null>(null);
  const [nameReset, setNameReset] = useState(0);
  const [cwdReset, setCwdReset] = useState(0);
  const [copied, setCopied] = useState(false);
  const cwdBox = useRef<HTMLDivElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  if (!group) return null;
  const copyCwd = async (text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  const setErr = (setter: typeof setNameErr) => (msg: string | null) => setter(msg ? { id: group.id, msg } : null);
  const nameError = nameErr?.id === group.id ? nameErr.msg : null;
  const cwdError = cwdErr?.id === group.id ? cwdErr.msg : null;
  const deleted = threads ? t("settings.deleteBodyThreads", { count: threads }) : t("settings.deleteBody");
  // a paired computer's group: its folder, IM channel and deleting it stay with that computer
  const remote = isRemote(groupId);

  const save = (p: Parameters<typeof api.updateGroup>[1], onFieldError?: (err: string | null) => void) =>
    api.updateGroup(group.id, p).then(
      async () => {
        onFieldError?.(null);
        await actions.reload();
        return true;
      },
      (e) => {
        const msg = errorText(e);
        if (onFieldError) onFieldError(msg);
        else actions.fail(msg);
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
    <div className="group-settings">
      <Setting
        label={t("settings.name")}
        error={nameError}
        onEscape={() => {
          setNameErr(null);
          setNameReset((n) => n + 1);
        }}
      >
        <Field
          key={`${group.id}-name-${nameReset}`}
          value={group.name}
          validate={(v) => (v.trim() ? null : t("settings.nameRequired"))}
          onError={setErr(setNameErr)}
          onSave={(v) => save({ name: v.trim() }, setErr(setNameErr))}
        />
      </Setting>

      <Setting
        label={t("settings.cwd")}
        help={remote ? t("settings.cwdRemote") : t("settings.cwdHint")}
        error={remote ? null : cwdError}
        onEscape={
          remote
            ? undefined
            : () => {
                setCwdErr(null);
                setCwdReset((n) => n + 1);
              }
        }
      >
        {remote ? (
          <div className="pset-static line">
            <span className="mono fill clip" {...tip(group.cwd, { clipped: true })}>
              {group.cwd}
            </span>
            <button
              type="button"
              className="tool"
              aria-label={t("common:action.copy")}
              {...tip(t("common:action.copy"))}
              onClick={() => void copyCwd(group.cwd)}
            >
              <Icon name={copied ? "check" : "copy"} size={14} />
            </button>
          </div>
        ) : (
          <div className="input-wrap pset-cwd" ref={cwdBox}>
            <Field
              key={`${group.id}-cwd-${cwdReset}`}
              bare
              mono
              value={group.cwd}
              validate={(v) => (v.trim() ? null : t("settings.cwdRequired"))}
              onError={setErr(setCwdErr)}
              onSave={(v) => save({ cwd: v.trim() }, setErr(setCwdErr))}
            />
            <button
              type="button"
              className="tool"
              aria-label={t("common:action.copy")}
              {...tip(t("common:action.copy"))}
              onClick={() => void copyCwd(cwdBox.current?.querySelector("input")?.value ?? group.cwd)}
            >
              <Icon name={copied ? "check" : "copy"} size={14} />
            </button>
          </div>
        )}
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

      {!remote && (
        <div className="danger-zone">
          <b>{t("settings.dangerZone")}</b>
          <small>{t("settings.dangerHint")}</small>
          <button type="button" className="btn mini destructive" onClick={() => void remove()}>
            {t("settings.delete")}
          </button>
        </div>
      )}
    </div>
  );
}
