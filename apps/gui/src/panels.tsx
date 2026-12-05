// Side panel (team grid + only what waits on the boss), the board (3 stages),
// and the task detail sheet.
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ENGINES, STATUSES, type Card, type CardStatus, type Member, type Message } from "./api";
import { MarkdownBody } from "./chat";
import { Avatar, EngineMark, Flag, Icon, Pips, STAGES, STATUS_STAGE, WorkDot, formsFor } from "./design";
import { actions, useStore, waitingOnBoss } from "./store";
import { Dialog, Seg, hhmm, previewText } from "./ui";
import { Label, SetupFields, type Setup } from "./memberSetup";
import { GroupSettings } from "./pages";

const EMPTY: never[] = [];

// ------------------------------------------------------------------ side panel
/** Scrolls the conversation to a message and flashes it. */
function jumpTo(id: number) {
  const target = document.getElementById(`m${id}`);
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("flash");
  void target.offsetWidth; // restart the animation
  target.classList.add("flash");
}

export function Panel({ groupId }: { groupId: number }) {
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const messages = useStore((s) => s.messages[groupId] ?? EMPTY) as Message[];
  const forms = useMemo(() => formsFor(members), [members]);
  const waiting = useMemo(() => waitingOnBoss(messages), [messages]);
  const [adding, setAdding] = useState(false);
  return (
    <aside className="panel">
      <div className="panel-head"><Icon name="team" size={16} /><h2>成员</h2><span className="panel-count">{members.length}</span></div>
      <div className="member-grid">
        {members.map((m) => (
          <button className="mg" key={m.id} title={`${m.name} · ${m.role || (m.is_lead ? "负责人" : "")}`} onClick={() => actions.setView("member", m.name)}>
            <Avatar form={forms[m.name]} size="lg" />
            <span className="mg-name"><span className="mg-txt">{m.name}</span>{m.status === "working" && <WorkDot />}</span>
          </button>
        ))}
        <button className="mg mg--add" title="手动添加成员（通常由 lead 按需招募）" onClick={() => setAdding(true)}>
          <span className="mg-plus"><Icon name="plus" size={16} /></span><span className="mg-name">添加</span>
        </button>
      </div>
      <div className="panel-scroll">
      <div className="panel-head panel-head--tasks"><Icon name="at" size={16} /><h2>待你决定</h2><span className="panel-count">{waiting.length}</span></div>
      <div className="panel-body">
        {waiting.map((m) => (
          // the card jumps to the question in the conversation; the button answers it
          <div className="needs needs--jump" key={m.id} role="button" tabIndex={0} title="跳到对话里的这条"
            onClick={(e) => { if (!(e.target as HTMLElement).closest("button")) jumpTo(m.id); }}
            onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); jumpTo(m.id); } }}>
            <div className="needs-q">
              <div className="from"><Flag kind="needs" /><span>{m.sender} · {hhmm(m.created_at)}</span></div>
              <div className="needs-text">{previewText(m, false)}</div>
            </div>
            <div className="needs-actions">
              <button className="btn btn--sm btn--primary" onClick={() => actions.reply(groupId, m.id)}><Icon name="reply" size={14} />回复 {m.sender}</button>
            </div>
          </div>
        ))}
        {!waiting.length && <div className="panel-quiet"><Icon name="check" size={14} />没有需要你决定的事</div>}
      </div>
      <div className="panel-head panel-head--set" id="group-settings"><Icon name="dial" size={16} /><h2>群设置</h2></div>
      <GroupSettings groupId={groupId} />
      </div>
      {adding && <Recruit groupId={groupId} onClose={() => setAdding(false)} />}
    </aside>
  );
}

function Recruit({ groupId, onClose }: { groupId: number; onClose: () => void }) {
  const api = useStore((s) => s.api)!;
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [setup, setSetup] = useState<Setup>({ engine: "claude", model: null, effort: null });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // mirrors the daemon's valid_name: starts with a-z; a-z 0-9 - _; not a reserved name
  const nameOk = /^[a-z][a-z0-9_-]{0,23}$/.test(name) && !["boss", "system", "all"].includes(name);
  const add = async () => {
    if (!nameOk || busy) return;
    setBusy(true);
    try { await api.recruit(groupId, name, { engine: setup.engine, model: setup.model ?? undefined, effort: setup.effort ?? undefined, role: role.trim() }); onClose(); }
    catch (e) { setErr(String((e as Error).message)); }
    finally { setBusy(false); }
  };
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) { e.preventDefault(); void add(); }
  };
  return (
    <Dialog title="添加成员" onClose={onClose} foot={<><button className="btn btn--ghost" onClick={onClose}>取消</button><button className="btn btn--primary" disabled={!nameOk || busy} aria-busy={busy} onClick={add}>添加</button></>}>
      <label className="field"><Label icon="person">名字</Label><input className="input" maxLength={24} value={name} placeholder="fe · be2 · writer（小写字母、数字、- _）" onChange={(e) => { setName(e.target.value.toLowerCase()); setErr(""); }} onKeyDown={onEnter} />{name && !nameOk ? <span className="help help--err">{/^[a-z][a-z0-9_-]*$/.test(name) ? "这个名字已保留" : "以小写字母开头，只用小写字母、数字、- _"}</span> : <span className="help">大家用 @名字 叫醒它</span>}</label>
      <label className="field"><Label icon="edit">角色</Label><input className="input" value={role} placeholder="一句话：它负责什么" onChange={(e) => { setRole(e.target.value); setErr(""); }} onKeyDown={onEnter} /></label>
      <SetupFields value={setup} onChange={setSetup} />
      {err && <div className="err-msg" role="alert">{err}</div>}
    </Dialog>
  );
}

// ------------------------------------------------------------------ board
function CardTile({ c, forms }: { c: Card; forms: Record<string, string> }) {
  return (
    <button className="card" onClick={() => actions.openCard(c.id)}>
      <span className="task-head"><span className="task-title">{c.title}</span><span className="task-id">#{c.id}</span></span>
      {c.flags.length > 0 && (
        <span className="task-state"><span className="task-flags">{c.flags.map((f) => <Flag key={f} kind={f} />)}</span></span>
      )}
      <span className="task-meta">
        {c.assignee ? <span className="owner"><Avatar form={forms[c.assignee]} seed={`${c.group_id}:${c.assignee}`} size="sm" /><span className="owner-txt">{c.assignee}</span></span> : <span className="t4">未分派</span>}
      </span>
    </button>
  );
}

export function Board({ groupId }: { groupId: number }) {
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useMemo(() => formsFor(members), [members]);
  return (
    // a click on empty board space closes the task peek; cards swap it
    <div className="board" onClick={(e) => { if (!(e.target as HTMLElement).closest("button, a")) actions.openCard(null); }}>
      {STATUSES.map((st, i) => {
        const col = cards.filter((c) => c.status === st).sort((a, b) => b.flags.length - a.flags.length || b.id - a.id);
        return (
          <div className="col" key={st}>
            <div className="col-head"><span className="idx">0{i + 1}</span><span className="nm">{STAGES[i]}</span><span className="t4">{col.length}</span></div>
            <div className="col-body">{col.length ? col.map((c) => <CardTile key={c.id} c={c} forms={forms} />) : <div className="col-empty" />}</div>
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ task sheet
export function TaskSheet({ groupId, cardId }: { groupId: number; cardId: number }) {
  const api = useStore((s) => s.api)!;
  const cardList = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const card = cardList.find((c) => c.id === cardId);
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const messages = useStore((s) => s.messages[groupId] ?? EMPTY) as Message[];
  const forms = useMemo(() => formsFor(members), [members]);
  const names = useMemo(() => new Set(members.map((m) => m.name)), [members]);
  const [tab, setTab] = useState<"body" | "msgs">("body");
  const [busy, setBusy] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setTab("body");
    setBusy(false);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [cardId]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus({ preventScroll: true });
    const esc = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("dialog[open]") && actions.openCard(null);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("keydown", esc); opener?.focus({ preventScroll: true }); };
  }, []);
  if (!card) return null;
  const cardRe = new RegExp(`(^|[^\\w&/#])#(?:card-)?${card.id}\\b`);
  const related = messages.filter((m) => m.text.split(/(```[\s\S]*?```|`[^`\n]*`)/g).some((part, i) => i % 2 === 0 && cardRe.test(part)));
  const owner = members.find((m) => m.name === card.assignee);
  const patch = async (p: Parameters<typeof api.updateCard>[2]) => {
    if (busy) return;
    setBusy(true);
    try { await api.updateCard(groupId, card.id, p); }
    catch (e) { actions.fail(String((e as Error).message)); }
    finally { setBusy(false); }
  };
  const move = (status: CardStatus) => void patch({ status });
  const toggle = (f: "review" | "blocked" | "needs") => void patch({ flags: card.flags.includes(f) ? card.flags.filter((x) => x !== f) : [...card.flags, f] });
  return (
    <div className="sheet slide-in">
      <div className="sheet-head">
        <div className="sheet-bar"><span className="t4">#{card.id}</span>{card.flags.map((f) => <Flag key={f} kind={f} />)}<span className="grow" />
          <button ref={close} className="icon-btn" title="关闭" onClick={() => actions.openCard(null)}><Icon name="close" size={16} /></button></div>
        <h2>{card.title}</h2>
        <Pips stage={STATUS_STAGE[card.status]} lg />
        <div className="facts">
          <span className="k">负责人</span><span className="v">{card.assignee ? <><Avatar form={forms[card.assignee]} seed={`${groupId}:${card.assignee}`} size="sm" />{card.assignee}{owner && <> · <EngineMark id={owner.engine} size={12} />{ENGINES.find((e) => e[0] === owner.engine)?.[1]}</>}</> : <span className="t4">未分派</span>}</span>
          <span className="k">建卡</span><span className="v">{card.created_by} · {hhmm(card.created_at)}</span>
          <span className="k">更新</span><span className="v">{hhmm(card.updated_at)}</span>
        </div>
        <Seg fill value={tab} onChange={setTab} options={[{ value: "body", label: <><Icon name="file" size={14} />说明</> }, { value: "msgs", label: <><Icon name="chat" size={14} />相关消息 {related.length}</> }]} />
      </div>
      <div className="sheet-body" ref={bodyRef}>
        {tab === "body" ? (
          <div className="md">{card.body.trim() ? <MarkdownBody text={card.body} names={names} cards={cardList} /> : <span className="t4">还没有说明</span>}</div>
        ) : (
          <div className="sheet-msgs">
            {related.map((m) => <button key={m.id} className="sheet-msg" onClick={() => {
              flushSync(() => { actions.openCard(null); actions.setView("chat"); });
              const target = document.getElementById(`m${m.id}`);
              target?.focus({ preventScroll: true });
              target?.scrollIntoView({ behavior: "smooth", block: "center" });
            }}><b>{m.sender}</b><span className="t4"> · {hhmm(m.created_at)}</span><span className="sheet-preview">{previewText(m).slice(0, 200)}</span></button>)}
            {!related.length && <span className="t4">群里还没有提到这张卡</span>}
          </div>
        )}
        <div className="sheet-actions">
          <span className="t3">通常由 lead 推进。你也可以：</span><span className="grow" />
          {card.status !== "done" && <button className="btn btn--sm" disabled={busy} onClick={() => toggle("review")}><Icon name="stage-review" size={14} />{card.flags.includes("review") ? "取消待评审" : "标记待评审"}</button>}
          {card.status !== "done" ? <button className="btn btn--sm" disabled={busy} onClick={() => move("done")}><Icon name="check" size={14} />完成</button> : <button className="btn btn--sm" disabled={busy} onClick={() => move("doing")}><Icon name="retry" size={14} />重新打开</button>}
        </div>
      </div>
    </div>
  );
}
