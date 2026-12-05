// Task detail sheet (peek over the board or the conversation).
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Avatar, EngineMark, Flag, Icon, Pips } from "../../design";
import { formsFor, STATUS_STAGE } from "../../design/helpers";
import { type Card, type CardStatus, ENGINES, type Member, type Message } from "../../lib/api";
import { hhmm, previewText } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { Seg } from "../../ui/Seg";
import { MarkdownBody } from "../chat/Markdown";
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
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus({ preventScroll: true });
    const esc = (e: KeyboardEvent) =>
      e.key === "Escape" && !document.querySelector("dialog[open]") && actions.openCard(null);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("keydown", esc);
      opener?.focus({ preventScroll: true });
    };
  }, []);
  if (!card) return null;
  const cardRe = new RegExp(`(^|[^\\w&/#])#(?:card-)?${card.id}\\b`);
  const related = messages.filter((m) =>
    m.text.split(/(```[\s\S]*?```|`[^`\n]*`)/g).some((part, i) => i % 2 === 0 && cardRe.test(part)),
  );
  const owner = members.find((m) => m.name === card.assignee);
  const patch = async (p: Parameters<typeof api.updateCard>[2]) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.updateCard(groupId, card.id, p);
    } catch (e) {
      actions.fail(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const move = (status: CardStatus) => void patch({ status });
  const toggle = (f: "review" | "blocked" | "needs") =>
    void patch({ flags: card.flags.includes(f) ? card.flags.filter((x) => x !== f) : [...card.flags, f] });
  return (
    <div className="sheet slide-in">
      <div className="sheet-head">
        <div className="sheet-bar">
          <span className="t4">#{card.id}</span>
          {card.flags.map((f) => (
            <Flag key={f} kind={f} />
          ))}
          <span className="grow" />
          <button ref={close} className="icon-btn" title="关闭" onClick={() => actions.openCard(null)}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <h2>{card.title}</h2>
        <Pips stage={STATUS_STAGE[card.status]} lg />
        <div className="facts">
          <span className="k">负责人</span>
          <span className="v">
            {card.assignee ? (
              <>
                <Avatar form={forms[card.assignee]} seed={`${groupId}:${card.assignee}`} size="sm" />
                {card.assignee}
                {!owner && (
                  <span className="left-tag" title={`${card.assignee} 已离开群`}>
                    （已离群）
                  </span>
                )}
                {owner && (
                  <>
                    {" "}
                    · <EngineMark id={owner.engine} size={12} />
                    {ENGINES.find((e) => e[0] === owner.engine)?.[1]}
                  </>
                )}
              </>
            ) : (
              <span className="t4">未分派</span>
            )}
          </span>
          <span className="k">建卡</span>
          <span className="v">
            {card.created_by} · {hhmm(card.created_at)}
          </span>
          <span className="k">更新</span>
          <span className="v">{hhmm(card.updated_at)}</span>
        </div>
        <Seg
          fill
          value={tab}
          onChange={setTab}
          options={[
            {
              value: "body",
              label: (
                <>
                  <Icon name="file" size={14} />
                  说明
                </>
              ),
            },
            {
              value: "msgs",
              label: (
                <>
                  <Icon name="chat" size={14} />
                  相关消息 {related.length}
                </>
              ),
            },
          ]}
        />
      </div>
      <div className="sheet-body">
        {tab === "body" ? (
          <div className="md">
            {card.body.trim() ? (
              <MarkdownBody text={card.body} names={names} cards={cardList} />
            ) : (
              <span className="t4">还没有说明</span>
            )}
          </div>
        ) : (
          <div className="sheet-msgs">
            {related.map((m) => (
              <button
                key={m.id}
                className="sheet-msg"
                onClick={() => {
                  flushSync(() => {
                    actions.openCard(null);
                    actions.setView("chat");
                  });
                  const target = document.getElementById(`m${m.id}`);
                  target?.focus({ preventScroll: true });
                  target?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
              >
                <b>{m.sender}</b>
                <span className="t4"> · {hhmm(m.created_at)}</span>
                <span className="sheet-preview">{previewText(m).slice(0, 200)}</span>
              </button>
            ))}
            {!related.length && <span className="t4">群里还没有提到这张卡</span>}
          </div>
        )}
        <div className="sheet-actions">
          <span className="t3">通常由 lead 推进。你也可以：</span>
          <span className="grow" />
          {card.status !== "done" && (
            <button className="btn btn--sm" disabled={busy} onClick={() => toggle("review")}>
              <Icon name="stage-review" size={14} />
              {card.flags.includes("review") ? "取消待评审" : "标记待评审"}
            </button>
          )}
          {card.status !== "done" ? (
            <button className="btn btn--sm" disabled={busy} onClick={() => move("done")}>
              <Icon name="check" size={14} />
              完成
            </button>
          ) : (
            <button className="btn btn--sm" disabled={busy} onClick={() => move("doing")}>
              <Icon name="retry" size={14} />
              重新打开
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
