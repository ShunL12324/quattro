// App settings (Ctrl/⌘ ,, the rail's 设置, the palette): updates, appearance, motion, engines, about.
// Group settings stay in the group's side panel.
import { useEffect, useState } from "react";

import { EngineMark, Icon } from "../design";
import { ENGINES, type EngineStatus, inTauri } from "../lib/api";
import { fullTime } from "../lib/format";
import { type MotionPref, setPref, type ThemePref, usePrefs } from "../lib/prefs";
import { actions, useStore } from "../lib/store";
import { checkForUpdate, installUpdate, setAutoUpdate, updatable, useAutoUpdate, useUpdate } from "../lib/updater";
import { Dialog } from "../ui/Dialog";
import { Seg } from "../ui/Seg";

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`switch ${on ? "on" : ""}`}
      onClick={() => onChange(!on)}
    >
      <span className="switch-knob" />
    </button>
  );
}

function Row({ title, help, children }: { title: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="aset-row">
      <div className="aset-row-txt">
        <span className="aset-row-title">{title}</span>
        {help && <span className="aset-row-help">{help}</span>}
      </div>
      <div className="aset-row-ctl">{children}</div>
    </div>
  );
}

function UpdateSection({ version }: { version: string | null }) {
  const state = useUpdate();
  const auto = useAutoUpdate();
  const busy = state.kind === "checking" || state.kind === "downloading" || state.kind === "restarting";
  const status =
    state.kind === "checking"
      ? "正在检查…"
      : state.kind === "latest"
        ? `已是最新版本 · ${fullTime(new Date(state.at).toISOString())} 检查`
        : state.kind === "ready"
          ? `有新版本 ${state.update.version}`
          : state.kind === "downloading"
            ? `下载中${state.percent === null ? "" : ` ${state.percent}%`}`
            : state.kind === "restarting"
              ? "正在安装并重启…"
              : state.kind === "failed"
                ? `没能完成：${state.error}`
                : "还没检查过";
  return (
    <section className="aset-sec">
      <h5>更新</h5>
      {!updatable ? (
        <p className="aset-note">开发版不检查更新；安装正式版后，这里可以检查和安装新版本。</p>
      ) : (
        <>
          <Row title={`当前版本 ${version ?? ""}`} help={status}>
            {state.kind === "ready" || (state.kind === "failed" && state.update) ? (
              <button
                type="button"
                className="btn btn--sm btn--primary"
                onClick={() => void installUpdate(state.kind === "ready" ? state.update : state.update!)}
              >
                更新并重启
              </button>
            ) : (
              <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void checkForUpdate()}>
                <Icon name="retry" size={14} />
                检查更新
              </button>
            )}
          </Row>
          {state.kind === "ready" && state.update.body && <p className="aset-notes">{state.update.body}</p>}
          <Row title="自动检查更新" help="启动时和之后每 6 小时检查一次；有新版本时标题栏会出现提示">
            <Switch on={auto} onChange={setAutoUpdate} label="自动检查更新" />
          </Row>
          <p className="aset-note">
            更新会先下载，再停下后台并重启：成员正在进行的回合会被中断，之后从原来的对话继续。
          </p>
        </>
      )}
    </section>
  );
}

export function Settings() {
  const api = useStore((s) => s.api);
  const prefs = usePrefs();
  const [version, setVersion] = useState<string | null>(null);
  const [daemon, setDaemon] = useState<string | null>(null);
  const [engines, setEngines] = useState<EngineStatus[] | null>(null);

  useEffect(() => {
    if (inTauri) void import("@tauri-apps/api/app").then((m) => m.getVersion().then(setVersion));
    api
      ?.health()
      .then((h) => setDaemon(h.version))
      .catch(() => setDaemon(null));
    api
      ?.engines()
      .then(setEngines)
      .catch(() => setEngines([]));
  }, [api]);

  return (
    <Dialog title="设置" width={560} onClose={() => actions.appSettings(false)}>
      <UpdateSection version={version} />
      <section className="aset-sec">
        <h5>外观</h5>
        <Row title="主题">
          <Seg<ThemePref>
            small
            value={prefs.theme}
            onChange={(v) => setPref("theme", v)}
            options={[
              { value: "dark", label: "深色" },
              { value: "paper", label: "浅色" },
              { value: "system", label: "跟随系统" },
            ]}
          />
        </Row>
        <Row title="动效" help="减少：去掉循环动画和大部分过渡">
          <Seg<MotionPref>
            small
            value={prefs.motion}
            onChange={(v) => setPref("motion", v)}
            options={[
              { value: "full", label: "完整" },
              { value: "reduce", label: "减少" },
            ]}
          />
        </Row>
      </section>
      <section className="aset-sec">
        <h5>引擎</h5>
        <div className="aset-engines">
          {ENGINES.map(([id, name]) => {
            const s = engines?.find((e) => e.id === id);
            return (
              <div key={id} className="aset-engine">
                <EngineMark id={id} size={16} color />
                <span className="grow">{name}</span>
                <span className={`aset-engine-st ${s?.available ? "ok" : ""}`} title={s?.error ?? undefined}>
                  {engines === null ? "检查中…" : s?.available ? "可用" : s?.missing ? "未安装" : "不可用"}
                </span>
              </div>
            );
          })}
        </div>
      </section>
      <section className="aset-sec">
        <h5>关于</h5>
        <div className="facts">
          <span className="k">应用</span>
          <span className="v">Quattro {version ?? (inTauri ? "" : "（浏览器）")}</span>
          <span className="k">后台</span>
          <span className="v">{daemon ? `${daemon} · ${api?.base.replace(/^https?:\/\//, "")}` : "没有连上"}</span>
          <span className="k">源码</span>
          <span className="v">
            <a href="https://github.com/ShunL12324/quattro" target="_blank" rel="noreferrer" onClick={openExternal}>
              github.com/ShunL12324/quattro
            </a>
          </span>
        </div>
      </section>
    </Dialog>
  );
}

function openExternal(e: React.MouseEvent<HTMLAnchorElement>) {
  if (!inTauri) return;
  e.preventDefault();
  const href = e.currentTarget.href;
  void import("@tauri-apps/plugin-opener").then((m) => m.openUrl(href));
}
