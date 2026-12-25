// What a thread is for, on top of its panel: the goal (the outcome once it is done), under it the boss's own words
// it began with; the pencil changes the goal.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Api, errorText, type Group } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { useFold } from "./folds";
import { Chevron } from "./parts";

export function Brief({ group: g }: { group: Group }) {
  const { t } = useTranslation("panel");
  const api = useStore((s) => s.api)!;
  const [open, toggle] = useFold(`${g.id}/brief`);
  const [editing, setEditing] = useState(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const goal = g.work?.goal ?? "";
  const closed = !!g.closed_at;
  const said = (closed && g.result) || goal;
  const leave = (next: string | null) => {
    setEditing(false);
    requestAnimationFrame(() => pencil.current?.focus({ preventScroll: true }));
    if (next !== null && next !== goal)
      void api.updateWork(g.id, { goal: next }).catch((e: unknown) => actions.fail(errorText(e)));
  };
  return (
    <div className="rp-brief">
      {editing && <GoalField goal={goal} onDone={leave} />}
      <div className="rp-goalline" hidden={editing}>
        <button type="button" className="rp-goal" aria-expanded={open} onClick={toggle}>
          <span className={said ? undefined : "none"}>{said || t("thread.noGoal")}</span>
          <Chevron />
        </button>
        {!closed && (
          <button
            ref={pencil}
            type="button"
            className="tool mini"
            aria-label={t("thread.editGoal")}
            {...tip(t("thread.editGoal"))}
            onClick={() => setEditing(true)}
          >
            <Icon name="edit" size={14} />
          </button>
        )}
      </div>
      <Unfold open={open}>
        <dl>
          {closed && !!g.result && !!goal && (
            <div className="rp-bpart">
              <dt>{t("thread.goal")}</dt>
              <dd>
                <span>{goal}</span>
              </dd>
            </div>
          )}
          <FirstWords groupId={g.id} />
        </dl>
      </Unfold>
    </div>
  );
}

/** Ctrl+Enter or Save keeps the goal, Esc or Cancel does not (`null`). */
function GoalField({ goal, onDone }: { goal: string; onDone: (goal: string | null) => void }) {
  const { t } = useTranslation(["panel", "common"]);
  const [text, setText] = useState(goal);
  return (
    <div className="rp-edit">
      <textarea
        autoFocus
        rows={Math.max(2, Math.ceil(text.length / 38))}
        maxLength={300}
        value={text}
        aria-label={t("thread.goal")}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const save = e.key === "Enter" && (e.ctrlKey || e.metaKey);
          if (!save && e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          onDone(save ? text.trim() : null);
        }}
      />
      <div>
        <button type="button" className="btn mini" onClick={() => onDone(null)}>
          {t("common:action.cancel")}
        </button>
        <button type="button" className="btn primary mini" onClick={() => onDone(text.trim())}>
          {t("common:action.save")}
        </button>
      </div>
    </div>
  );
}

interface Words {
  id: number;
  text: string;
}
const read = new WeakMap<Api, Map<number, Words | null>>();
/** Pages of the boss's messages looked through for the first one. */
const PAGES = 10;
const PAGE = 200;

async function firstWords(api: Api, thread: number): Promise<Words | null> {
  let first: Words | null = null;
  for (let i = 0, before: number | undefined; i < PAGES; i++) {
    const page = await api.messages(thread, { sender: "boss", before, limit: PAGE });
    if (!page.length) break;
    before = Math.min(...page.map((m) => m.id));
    // (an older daemon leaves the sender out of its search)
    for (const m of page)
      if (m.sender === "boss" && m.kind !== "system" && m.text.trim() && (!first || m.id < first.id)) first = m;
    if (page.length < PAGE) break;
  }
  return first;
}

/** The boss's first message in the thread; a click shows it in the chat. Nothing where there is none. */
function FirstWords({ groupId }: { groupId: number }) {
  const { t } = useTranslation("panel");
  const api = useStore((s) => s.api)!;
  const [words, setWords] = useState(() => read.get(api)?.get(groupId) ?? null);
  useEffect(() => {
    let live = true;
    void firstWords(api, groupId).then(
      (w) => {
        if (!read.has(api)) read.set(api, new Map());
        read.get(api)!.set(groupId, w);
        if (live) setWords(w);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, groupId]);
  if (!words) return null;
  return (
    <div className="rp-bpart">
      <dt>{t("thread.words")}</dt>
      <dd>
        <button
          type="button"
          className="rp-link rp-words"
          {...tip(t("thread.showWords"))}
          onClick={() => void goTo(groupId, words.id)}
        >
          {words.text}
        </button>
      </dd>
    </div>
  );
}
