// A member's engine · model · effort · instructions as setting rows.

import type { ReactNode } from "react";

import { type Engine, type Member } from "../../lib/api";
import { actions, useStore } from "../../lib/store";
import { Field } from "../../ui/Field";
import { EffortPicker, EnginePicker, ModelPicker } from "./setup";
export function SettingRow({
  k,
  d,
  children,
  top = false,
}: {
  k: string;
  d?: string;
  children: ReactNode;
  top?: boolean;
}) {
  return (
    <div className="set-row" style={top ? { alignItems: "start" } : undefined}>
      <div>
        <div className="k">{k}</div>
        {d && <div className="d">{d}</div>}
      </div>
      <div className="v">{children}</div>
    </div>
  );
}

/** Engine · model · effort · instructions for one member (saved as you change them). */
export function MemberConfigRows({ groupId, m }: { groupId: number; m: Member }) {
  const api = useStore((s) => s.api)!;
  const save = (cfg: Parameters<typeof api.configure>[2]) =>
    api.configure(groupId, m.name, cfg).then(
      () => true,
      (e) => {
        actions.fail(String(e.message));
        return false;
      },
    );
  return (
    <>
      <SettingRow k="引擎" d="切换会开始新会话">
        <EnginePicker value={m.engine} onChange={(e: Engine) => void save({ engine: e, model: "", effort: "" })} />
      </SettingRow>
      <SettingRow k="模型" d="列表由引擎自己报告">
        <ModelPicker
          engine={m.engine}
          value={m.model}
          onChange={(model) => void save({ model: model ?? "", effort: "" })}
        />
      </SettingRow>
      <SettingRow k="推理强度" d="越高越慢，也越仔细">
        <EffortPicker
          engine={m.engine}
          model={m.model}
          value={m.effort}
          onChange={(effort) => void save({ effort: effort ?? "" })}
        />
      </SettingRow>
      <SettingRow k="自定义提示" d="每一轮都附加到系统提示后面" top>
        <Field
          area
          value={m.instructions}
          placeholder="例如：合并前必须跑完 cargo test。"
          onSave={(v) => save({ instructions: v })}
        />
      </SettingRow>
    </>
  );
}
