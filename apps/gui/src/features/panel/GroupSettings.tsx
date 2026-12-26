// A project's settings, a page in the place of the chat: form rows on one left edge, saved as you change them, and
// deleting it at the end.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { errorText, isRemote } from "../../lib/api";
import { channelName } from "../../lib/im";
import { actions, useStore } from "../../lib/store";
import { mainOf } from "../../lib/threads";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { Help } from "../../ui/Form";
import { Select } from "../../ui/Select";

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

/** The group's settings, inline in the side panel (saved as you change them). */
export function GroupSettings({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const api = useStore((s) => s.api)!;
  // (in a thread: its project's settings, which hold in all of them)
  const group = useStore((s) => s.groups.find((g) => g.id === mainOf(s.groups, groupId)));
  const threads = useStore((s) => s.groups.filter((g) => g.project === group?.id && !g.draft).length);
  const channels = useStore((s) => s.im);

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
            <small>{deleted}</small>
            <button type="button" className="btn mini danger" onClick={() => void remove()}>
              {t("settings.delete")}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
