// Group settings, the side panel's 群设置 tab (design/js/pages/detail.js group, #card-187): a title
// like 群资料's; the name and folder stacked under their labels across the width; chain budget and IM
// channel as a label with a short control on its right, each hint on its own line below; deleting
// the group as a danger text button. Everything shares one left edge.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Row } from "../../app/SettingsRow";
import { Icon } from "../../design";
import { errorText, isRemote } from "../../lib/api";
import { channelName } from "../../lib/im";
import { actions, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
/** A text field stacked under its label, its hint below (design: label.stack). */
function PRow({ k, d, children }: { k: string; d?: string; children: ReactNode }) {
  return (
    <div className="pset-row">
      <span className="aset-row-title">{k}</span>
      {children}
      {d && <small className="aset-row-help">{d}</small>}
    </div>
  );
}

/** The group's settings, inline at the bottom of the side panel (saved as you change them). */
export function GroupSettings({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const api = useStore((s) => s.api)!;
  const group = useStore((s) => s.groups.find((g) => g.id === groupId));
  const channels = useStore((s) => s.im);
  if (!group) return null;
  // a paired computer's group: its folder, IM channel and deleting it stay with that computer
  const remote = isRemote(groupId);
  const save = (p: Parameters<typeof api.updateGroup>[1]) =>
    api.updateGroup(groupId, p).then(
      async () => {
        await actions.reload();
        return true;
      },
      (e) => {
        actions.fail(errorText(e));
        return false;
      },
    );
  return (
    <div className="pset">
      <div className="section-title">
        <h3>{t("tabs.settings")}</h3>
      </div>
      <PRow k={t("settings.name")}>
        <Field
          value={group.name}
          onSave={(v) => {
            const name = v.trim();
            return name ? save({ name }) : Promise.resolve(false);
          }}
        />
      </PRow>
      <PRow k={t("settings.cwd")} d={remote ? t("settings.cwdRemote") : t("settings.cwdHint")}>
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
      </PRow>
      <div className="pset-row">
        <Row title={t("settings.chain")}>
          <Field num value={String(group.chain_budget)} onSave={(v) => save({ chain_budget: Number(v) })} />
        </Row>
        <small className="aset-row-help">{t("settings.chainHint")}</small>
      </div>
      {!remote && (
        <div className="pset-row">
          <Row title={t("settings.im")}>
            <div className="aset-select">
              <Select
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
            </div>
          </Row>
          <small className="aset-row-help">{t("settings.imHint")}</small>
        </div>
      )}
      {!remote && (
        <div className="pset-end">
          <button
            className="btn btn--ghost btn--danger pset-delete"
            onClick={async () => {
              if (
                !(await confirmAction({
                  title: t("settings.deleteTitle", { name: group.name }),
                  body: t("settings.deleteBody"),
                  action: t("common:action.delete"),
                  danger: true,
                }))
              )
                return;
              try {
                await api.deleteGroup(groupId);
                await actions.reload();
              } catch (e) {
                actions.fail(errorText(e));
              }
            }}
          >
            <Icon name="trash" size={14} />
            {t("settings.delete")}
          </button>
        </div>
      )}
    </div>
  );
}
