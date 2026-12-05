// Window chrome: the title bar (brand · current group · chat/board · panel toggle ·
// window controls) and the rail (search · groups with counts · new group).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { inTauri } from "./api";
import { Icon, LogoMark, Wordmark, groupMark } from "./design";
import { Label, SetupFields, type Setup } from "./memberSetup";
import { actions, getState, useStore } from "./store";
import { Dialog, DialogLayer, Seg } from "./ui";

const EMPTY: never[] = [];
const isMac = navigator.userAgent.includes("Mac");

async function win() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

export function TitleBar() {
  const group = useStore((s) => s.groups.find((g) => g.id === s.active));
  const view = useStore((s) => s.view);
  const panelOpen = useStore((s) => s.panelOpen);
  const waiting = useStore((s) => (s.active !== null ? (s.groups.find((g) => g.id === s.active)?.waiting ?? 0) : 0));
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!inTauri || isMac) return;
    let active = true;
    const sync = async () => {
      const value = await (await win()).isMaximized();
      if (active) setMaximized(value);
    };
    void sync();
    window.addEventListener("resize", sync);
    return () => { active = false; window.removeEventListener("resize", sync); };
  }, []);
  const showPanelToggle = !!group && view === "chat";
  return (
    <div className={`titlebar ${isMac ? "titlebar--mac" : ""}`} data-tauri-drag-region>
      {!isMac && <div className="brand" data-tauri-drag-region><LogoMark size={18} /><Wordmark height={9} /></div>}
      {group && (view === "chat" || view === "board") && (
        <>
          {/* the switch comes first so its position never depends on the group name's length */}
          <Seg small value={view} onChange={(v) => actions.setView(v)} options={[
            { value: "chat", label: <><Icon name="chat" size={14} />对话</> },
            { value: "board", label: <><Icon name="board" size={14} />看板</> },
          ]} />
          <div className="tb-group"><span className="gm">{groupMark(group.name)}</span><b>{group.name}</b></div>
        </>
      )}
      {group && view === "settings" && <div className="tb-group"><span className="gm"><Icon name="dial" size={12} /></span><b>群设置 · {group.name}</b></div>}
      {group && view === "member" && <div className="tb-group"><span className="gm"><Icon name="person" size={12} /></span><b>成员 · {group.name}</b></div>}
      <div className="tb-right">
        {showPanelToggle && (
          <button className={`icon-btn tb-panel ${panelOpen ? "on" : ""}`} aria-expanded={panelOpen} title={`收起 / 展开侧栏（${isMac ? "⌘" : "Ctrl"} + \\）`} onClick={() => actions.togglePanel()}>
            <Icon name="panel" size={16} />
            {!panelOpen && waiting > 0 && <span className="count count--needs">{waiting}</span>}
          </button>
        )}
        {inTauri && !isMac && (
          <div className="win-btns">
            <button title="最小化" onClick={async () => (await win()).minimize()}><Icon name="win-min" size={16} /></button>
            <button title={maximized ? "还原" : "最大化"} onClick={async () => (await win()).toggleMaximize()}><Icon name={maximized ? "win-restore" : "win-max"} size={16} /></button>
            <button className="close" title="关闭窗口" onClick={async () => (await win()).close()}><Icon name="win-close" size={16} /></button>
          </div>
        )}
      </div>
    </div>
  );
}

export function Rail() {
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const view = useStore((s) => s.view);
  const seen = useStore((s) => s.seen);
  const [creating, setCreating] = useState(false);
  const [palette, setPalette] = useState(false);
  const hl = useRef<HTMLDivElement>(null);
  const shown = useRef(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") || e.altKey || e.shiftKey) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette(true); }
      if ((e.ctrlKey || e.metaKey) && e.key === "\\" && getState().active !== null && getState().view === "chat") { e.preventDefault(); actions.togglePanel(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const enter = (el: HTMLElement) => {
    if (!hl.current) return;
    hl.current.style.transition = shown.current ? "transform 260ms cubic-bezier(.2,.9,.3,1), opacity 80ms" : "opacity 80ms";
    hl.current.style.transform = `translateY(${el.offsetTop}px)`;
    hl.current.style.opacity = "1";
    shown.current = true;
  };
  return (
    <aside className="rail">
      <button className="rail-search" onClick={() => setPalette(true)}>
        <Icon name="search" size={16} /><span className="grow">搜索</span><span className="kbd">{isMac ? "⌘" : "Ctrl"}</span><span className="kbd">K</span>
      </button>
      <div className="rail-head">
        <span className="label"><i>01</i>群</span>
        <button className="icon-btn icon-btn--sm" title="新建群" onClick={() => setCreating(true)}><Icon name="plus" size={14} /></button>
      </div>
      <div className="rail-list" onPointerLeave={() => { shown.current = false; if (hl.current) hl.current.style.opacity = "0"; }}>
        <div className="rail-hl" ref={hl} />
        {groups.map((g) => {
          const unread = g.id !== active && (g.last_message_id ?? 0) > (seen[g.id] ?? 0);
          const waiting = g.waiting ?? 0;
          const mentioned = g.id !== active && (g.last_mention_id ?? 0) > (seen[g.id] ?? 0);
          return (
            <button key={g.id} aria-current={g.id === active ? "true" : undefined} className={`rail-item ${g.id === active ? "on" : ""} ${unread ? "unread" : ""}`}
              onPointerEnter={(e) => enter(e.currentTarget)} onClick={() => void actions.open(g.id)}>
              <span className="gm">{groupMark(g.name)}</span>
              <span className="nm">{g.name}</span>
              {waiting > 0 ? <span className="count count--needs" title={`${waiting} 件待你决定`}>{waiting}</span> : mentioned ? <span className="count count--at" title="有人 @ 你">@</span> : unread ? <span className="count dot" /> : null}
            </button>
          );
        })}
      </div>
      <div className="rail-foot">
        <button className={`icon-btn ${view === "settings" ? "on" : ""}`} aria-current={view === "settings" ? "page" : undefined} disabled={active === null} title="群设置" onClick={() => actions.setView(view === "settings" ? "chat" : "settings")}><Icon name="dial" size={18} /></button>
      </div>
      {creating && <NewGroup onClose={() => setCreating(false)} />}
      {palette && <Palette onClose={() => setPalette(false)} onNew={() => { setPalette(false); setCreating(true); }} />}
    </aside>
  );
}

export function NewGroup({ onClose }: { onClose: () => void }) {
  const api = useStore((s) => s.api)!;
  const [cwd, setCwd] = useState("");
  const [name, setName] = useState("");
  const [lead, setLead] = useState<Setup>({ engine: "claude", model: null, effort: null });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pick = async () => {
    if (!inTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true });
    if (typeof dir === "string") {
      setCwd(dir);
      setErr("");
      if (!name) setName(dir.split(/[\\/]/).filter(Boolean).pop() ?? "");
    }
  };
  const create = async () => {
    if (!cwd.trim() || busy) return;
    setBusy(true);
    try {
      const g = await api.createGroup(name.trim() || cwd.split(/[\\/]/).filter(Boolean).pop() || "group", cwd.trim(), { engine: lead.engine, model: lead.model ?? undefined, effort: lead.effort ?? undefined, role: "负责人" });
      await actions.reload();
      actions.setView("chat");
      await actions.open(g.id);
      onClose();
    } catch (e) {
      setErr(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); void create(); }
  };
  return (
    <Dialog title="新建群" onClose={onClose} foot={<><button className="btn btn--ghost" onClick={onClose}>取消</button><button className="btn btn--primary" disabled={!cwd.trim() || busy} aria-busy={busy} onClick={create}>建群</button></>}>
      <label className="field"><Label icon="folder">主要工作目录</Label>
        <div className="input-row"><input className="input input--mono" autoFocus value={cwd} placeholder="~/projects/…" onChange={(e) => { setCwd(e.target.value); setErr(""); }} onKeyDown={onEnter} />{inTauri && <button type="button" className="btn" onClick={pick}><Icon name="folder" size={16} />选择</button>}</div>
      </label>
      <label className="field"><Label icon="chat">群名</Label><input className="input" value={name} placeholder="默认取目录名" onChange={(e) => { setName(e.target.value); setErr(""); }} onKeyDown={onEnter} /></label>
      <div className="dialog-sec"><Icon name="baton" size={14} />负责人</div>
      <SetupFields value={lead} onChange={setLead} />
      {err && <div className="err-msg" role="alert">{err}</div>}
    </Dialog>
  );
}

function Palette({ onClose, onNew }: { onClose: () => void; onNew: () => void }) {
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const members = useStore((s) => (s.active !== null ? (s.members[s.active] ?? EMPTY) : EMPTY));
  const cards = useStore((s) => (s.active !== null ? (s.cards[s.active] ?? EMPTY) : EMPTY));
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const items = useMemo(() => {
    const all = [
      ...groups.map((g) => ({ key: `g${g.id}`, icon: "chat", label: g.name, hint: g.id === active ? "当前群" : "切换到群", run: () => actions.open(g.id) })),
      ...members.map((m) => ({ key: `m${m.id}`, icon: "person", label: `@${m.name}`, hint: m.role || (m.is_lead ? "负责人 · 成员" : "打开成员"), run: () => actions.setView("member", m.name) })),
      ...cards.map((c) => ({ key: `c${c.id}`, icon: "tasks", label: `#${c.id} ${c.title}`, hint: "打开任务", run: () => actions.openCard(c.id) })),
      { key: "new", icon: "plus", label: "新建群", hint: "", run: onNew },
      ...(active !== null ? [
        { key: "chat", icon: "chat", label: "对话", hint: "", run: () => actions.setView("chat") },
        { key: "board", icon: "board", label: "看板", hint: "", run: () => actions.setView("board") },
        { key: "set", icon: "dial", label: "群设置", hint: "", run: () => actions.setView("settings") },
      ] : []),
    ];
    const t = q.trim().toLowerCase();
    return t ? all.filter((i) => i.label.toLowerCase().includes(t) || i.hint.toLowerCase().includes(t)) : all;
  }, [q, groups, members, cards, active, onNew]);
  const idx = items.length ? Math.min(sel, items.length - 1) : 0;
  useLayoutEffect(() => {
    const row = list.current?.querySelectorAll<HTMLElement>(".palette-item")[idx];
    const box = list.current;
    if (!row || !box) return;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, [idx, items.length]);
  const run = (i: number) => { const it = items[i]; if (it) { onClose(); void it.run(); } };
  return (
    <DialogLayer title="搜索" palette onClose={onClose}>
      <div className="palette pop-in">
        <div className="palette-input"><Icon name="search" size={16} />
          <input autoFocus value={q} placeholder="搜索群、成员、任务，或输入命令" onChange={(e) => { setQ(e.target.value); setSel(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (!items.length) return;
              if (e.key === "ArrowDown") { e.preventDefault(); setSel(Math.min(idx + 1, items.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel(Math.max(idx - 1, 0)); }
              else if (e.key === "Home") { e.preventDefault(); setSel(0); }
              else if (e.key === "End") { e.preventDefault(); setSel(items.length - 1); }
              else if (e.key === "Enter") { e.preventDefault(); run(idx); }
            }} />
        </div>
        <div className="palette-list" role="listbox" ref={list}>
          {items.map((it, i) => (
            <div key={it.key} role="option" aria-selected={i === idx} className={`palette-item ${i === idx ? "on" : ""}`} onMouseEnter={() => setSel(i)} onMouseDown={(e) => { e.preventDefault(); run(i); }}>
              <Icon name={it.icon} size={16} /><span className="grow">{it.label}</span>{it.hint && <span className="palette-hint t4 small">{it.hint}</span>}
            </div>
          ))}
          {!items.length && <div className="panel-quiet">没有匹配的结果</div>}
        </div>
      </div>
    </DialogLayer>
  );
}
