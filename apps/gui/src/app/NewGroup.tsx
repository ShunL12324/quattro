// New-group dialog: working directory plus the lead's engine, model and effort.
import type { KeyboardEvent } from "react";
import { useState } from "react";

import { Icon } from "../design";
import { useDefaultEngine } from "../features/members/models";
import { type Setup, SetupFields } from "../features/members/setup";
import { inTauri } from "../lib/api";
import { focusComposer } from "../lib/focus";
import { actions, useStore } from "../lib/store";
import { Dialog } from "../ui/Dialog";
import { Label } from "../ui/Label";
/** The group's default name: the directory's last part (either separator, trailing ones ignored). */
const dirName = (dir: string) => dir.trim().split(/[\\/]/).filter(Boolean).pop() ?? "";

export function NewGroup({ onClose }: { onClose: () => void }) {
  const api = useStore((s) => s.api)!;
  const [cwd, setCwd] = useState("");
  const [name, setName] = useState("");
  const [picked, setLead] = useState<Setup | null>(null);
  // until the boss picks, the lead runs on the first engine this machine can run
  const defaultEngine = useDefaultEngine();
  const lead = picked ?? { engine: defaultEngine, model: null, effort: null };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pick = async () => {
    if (!inTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true });
    if (typeof dir === "string") {
      setCwd(dir);
      setErr("");
      if (!name) setName(dirName(dir));
    }
  };
  const create = async () => {
    if (!cwd.trim() || busy) return;
    setBusy(true);
    try {
      const g = await api.createGroup(name.trim() || dirName(cwd) || "group", cwd.trim(), {
        engine: lead.engine,
        model: lead.model ?? undefined,
        effort: lead.effort ?? undefined,
        role: "负责人",
      });
      await actions.reload();
      actions.setView("chat");
      await actions.open(g.id);
      onClose();
      // the closing dialog hands focus back to its opener; the caret belongs in the new chat
      requestAnimationFrame(focusComposer);
    } catch (e) {
      setErr(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      void create();
    }
  };
  return (
    <Dialog
      title="新建群"
      onClose={onClose}
      foot={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn--primary" disabled={!cwd.trim() || busy} aria-busy={busy} onClick={create}>
            建群
          </button>
        </>
      }
    >
      <label className="field">
        <Label icon="folder">主要工作目录</Label>
        <div className="input-row">
          <input
            className="input input--mono"
            autoFocus
            value={cwd}
            placeholder="~/projects/…"
            title={cwd || undefined}
            onChange={(e) => {
              setCwd(e.target.value);
              setErr("");
            }}
            onKeyDown={onEnter}
          />
          {inTauri && (
            <button type="button" className="btn" onClick={pick}>
              <Icon name="folder" size={16} />
              选择
            </button>
          )}
        </div>
        <span className="help">团队会在这里读写文件。想先看方案再动手，就在对话里说"先给方案，等我同意再改"。</span>
      </label>
      <label className="field">
        <Label icon="chat">群名</Label>
        <input
          className="input"
          value={name}
          placeholder={dirName(cwd) || "默认取目录名"}
          onChange={(e) => {
            setName(e.target.value);
            setErr("");
          }}
          onKeyDown={onEnter}
        />
      </label>
      <section className="dialog-group" aria-label="负责人">
        <div className="dialog-group-head">
          <Icon name="person" size={14} />
          <span>负责人</span>
          <span className="dialog-group-hint">接收你的消息、拆任务、找人 · 保持默认即可开始</span>
        </div>
        <div className="dialog-group-body">
          <SetupFields value={lead} onChange={setLead} />
        </div>
      </section>
      {err && (
        <div className="err-msg" role="alert">
          {err}
        </div>
      )}
    </Dialog>
  );
}
