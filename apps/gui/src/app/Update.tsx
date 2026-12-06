// A new release, offered in the title bar: checked on start and every few hours (release builds in
// the desktop app only). Installing stops the daemon first, so the new version starts its own.
import type { Update as Pending } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";

import { inTauri } from "../lib/api";
import { actions, useStore } from "../lib/store";

const EVERY = 6 * 60 * 60 * 1000;

type State = { kind: "idle" } | { kind: "ready"; update: Pending } | { kind: "busy"; label: string };

export function UpdateButton() {
  const api = useStore((s) => s.api);
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    if (!inTauri || import.meta.env.DEV) return;
    let active = true;
    const look = async () => {
      try {
        const { check } = await import("@tauri-apps/plugin-updater");
        const update = await check();
        if (active && update) setState((s) => (s.kind === "busy" ? s : { kind: "ready", update }));
      } catch {
        // offline or no release yet: look again later
      }
    };
    void look();
    const timer = setInterval(look, EVERY);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  if (state.kind === "idle") return null;

  const install = async (update: Pending) => {
    let total = 0;
    let got = 0;
    setState({ kind: "busy", label: "下载中" });
    try {
      // download first, so a failed download leaves the daemon (and the members' work) alone
      await update.download((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        if (e.event === "Progress" && total) {
          got += e.data.chunkLength;
          setState({ kind: "busy", label: `下载中 ${Math.min(99, Math.round((got / total) * 100))}%` });
        }
      });
      setState({ kind: "busy", label: "正在重启" });
      await api?.shutdown().catch(() => undefined);
      await update.install();
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      actions.fail(`更新失败：${String((e as Error).message ?? e)}`);
      setState({ kind: "ready", update });
    }
  };

  return state.kind === "busy" ? (
    <span className="tb-update tb-update--busy">{state.label}</span>
  ) : (
    <button
      type="button"
      className="tb-update"
      title={`更新到 ${state.update.version} 并重启 Quattro（成员正在进行的回合会被中断）`}
      onClick={() => void install(state.update)}
    >
      <span className="tb-update-dot" />
      新版本 {state.update.version}
    </button>
  );
}
