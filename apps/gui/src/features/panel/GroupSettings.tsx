// Group settings, inline at the bottom of the side panel.

import type { ReactNode } from "react";

import { Icon } from "../../design";
import { type Member } from "../../lib/api";
import { actions, EMPTY, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { MemberConfigRows } from "../members/MemberConfig";
/** One stacked field for the side panel: label, control, hint. */
function PRow({ k, d, children }: { k: string; d?: string; children: ReactNode }) {
  return (
    <div className="pset-row">
      <div className="k">{k}</div>
      {children}
      {d && <div className="d">{d}</div>}
    </div>
  );
}

/** The group's settings, inline at the bottom of the side panel (saved as you change them). */
export function GroupSettings({ groupId }: { groupId: number }) {
  const api = useStore((s) => s.api)!;
  const group = useStore((s) => s.groups.find((g) => g.id === groupId));
  const lead = useStore((s) => (s.members[groupId] ?? EMPTY).find((m: Member) => m.is_lead));
  if (!group) return null;
  const save = (p: Parameters<typeof api.updateGroup>[1]) =>
    api.updateGroup(groupId, p).then(
      async () => {
        await actions.reload();
        return true;
      },
      (e) => {
        actions.fail(String(e.message));
        return false;
      },
    );
  return (
    <div className="pset">
      <PRow k="群名">
        <Field
          value={group.name}
          onSave={(v) => {
            const name = v.trim();
            return name ? save({ name }) : Promise.resolve(false);
          }}
        />
      </PRow>
      <PRow k="主要工作目录" d="成员从这里开始工作；需要时它们也能读写这台电脑上的其他目录">
        <Field
          mono
          value={group.cwd}
          onSave={(v) => {
            const cwd = v.trim();
            return cwd ? save({ cwd }) : Promise.resolve(false);
          }}
        />
      </PRow>
      <PRow k="成员间接力上限" d="你不在时，成员之间最多连续互相叫醒几次；到了就暂停，等你说话再继续">
        <Field num value={String(group.chain_budget)} onSave={(v) => save({ chain_budget: Number(v) })} />
      </PRow>
      {lead && (
        <>
          <div className="pset-sub">负责人 · {lead.name}</div>
          <MemberConfigRows groupId={groupId} m={lead} row={PRow} />
        </>
      )}
      <button
        className="btn btn--ghost pset-delete"
        onClick={async () => {
          if (
            !(await confirmAction({
              title: `删除群 ${group.name}？`,
              body: "成员、消息和看板会一起删除；工作目录里的文件不受影响。",
              action: "删除",
              danger: true,
            }))
          )
            return;
          try {
            await api.deleteGroup(groupId);
            await actions.reload();
          } catch (e) {
            actions.fail(String((e as Error).message));
          }
        }}
      >
        <Icon name="trash" size={14} />
        删除这个群
      </button>
    </div>
  );
}
