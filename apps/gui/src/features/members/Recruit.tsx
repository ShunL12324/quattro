// Add-member dialog (name validated like the daemon's valid_name).
import type { KeyboardEvent } from "react";
import { useState } from "react";

import { useStore } from "../../lib/store";
import { Dialog } from "../../ui/Dialog";
import { Label } from "../../ui/Label";
import { useDefaultEngine } from "./models";
import { type Setup, SetupFields } from "./setup";
export function Recruit({ groupId, onClose }: { groupId: number; onClose: () => void }) {
  const api = useStore((s) => s.api)!;
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [picked, setSetup] = useState<Setup | null>(null);
  // until the boss picks, the first engine this machine can run
  const defaultEngine = useDefaultEngine();
  const setup = picked ?? { engine: defaultEngine, model: null, effort: null };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // mirrors the daemon's valid_name: starts with a-z; a-z 0-9 - _; not a reserved name
  const nameOk = /^[a-z][a-z0-9_-]{0,23}$/.test(name) && !["boss", "system", "all"].includes(name);
  const add = async () => {
    if (!nameOk || busy) return;
    setBusy(true);
    try {
      await api.recruit(groupId, name, {
        engine: setup.engine,
        model: setup.model ?? undefined,
        effort: setup.effort ?? undefined,
        role: role.trim(),
      });
      onClose();
    } catch (e) {
      setErr(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      void add();
    }
  };
  return (
    <Dialog
      title="添加成员"
      onClose={onClose}
      foot={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn--primary" disabled={!nameOk || busy} aria-busy={busy} onClick={add}>
            添加
          </button>
        </>
      }
    >
      <label className="field">
        <Label icon="person">名字</Label>
        <input
          className="input"
          maxLength={24}
          value={name}
          placeholder="fe · be2 · writer（小写字母、数字、- _）"
          onChange={(e) => {
            setName(e.target.value.toLowerCase());
            setErr("");
          }}
          onKeyDown={onEnter}
        />
        {name && !nameOk ? (
          <span className="help help--err">
            {/^[a-z][a-z0-9_-]*$/.test(name) ? "这个名字已保留" : "以小写字母开头，只用小写字母、数字、- _"}
          </span>
        ) : (
          <span className="help">大家用 @名字 叫醒它</span>
        )}
      </label>
      <label className="field">
        <Label icon="edit">角色</Label>
        <input
          className="input"
          value={role}
          placeholder="一句话：它负责什么"
          onChange={(e) => {
            setRole(e.target.value);
            setErr("");
          }}
          onKeyDown={onEnter}
        />
      </label>
      <SetupFields value={setup} onChange={setSetup} />
      {err && (
        <div className="err-msg" role="alert">
          {err}
        </div>
      )}
    </Dialog>
  );
}
