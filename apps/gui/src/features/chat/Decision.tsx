// A decision the lead asks the boss for (Silver design/css/decision.css):
// the heading row (待你决定 + optional right-side 查看说明 toggle), question, options A/B… with
// the recommended one marked, a sunken 其他想法 reply entry in the card (typing there and picking
// an option exclude each other: one answer) and primary 确认. Once answered it folds into one line
// in place with the settle animation; expanding it shows the question, its options and the answer.
import { Component, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { iconMotion } from "../../design/helpers";
import { animate, reveal } from "../../design/motion";
import { errorText, type Message } from "../../lib/api";
import { clearDecisionDraft, useDecisionDraft } from "../../lib/decisionDrafts";
import { sizesItself } from "../../lib/fieldSizing";
import { askPrompt, plain } from "../../lib/format";
import { isMac } from "../../lib/platform";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { MarkdownBody } from "./Markdown";

type Ask = NonNullable<Message["ask"]>;

/** Visual length of a note: CJK characters count double so English and Chinese wrap at the same threshold. */
const proseLength = (text: string) => [...text].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 2 : 1), 0);

/** Supplementary text that can fold behind 查看说明: plain prose only, and only when it is long enough
 *  to warrant hiding (a short one-line note stays directly under the question). Anything with pictures,
 *  links, lists or tables may carry the consequences or the evidence, so it stays in view. */
const foldable = (context: string) =>
  !/!\[|\]\(|^\s*([-*+]|\d+[.)]|\|)\s/m.test(context) && (context.includes("\n") || proseLength(context) >= 100);

/** The question (its first line, or first question in it) and the context after it. */
function split(prompt: string): [string, string] {
  const text = prompt.trim();
  const nl = text.indexOf("\n");
  if (nl > 0) return [text.slice(0, nl), text.slice(nl + 1).trim()];
  const q = /^(.+?[?？])\s*(\S[\s\S]*)$/.exec(text);
  return q ? [q[1], q[2]] : [text, ""];
}

/** A decision answered while on screen: the card settles into its one line (design's respond()). A class,
 *  as only that is told right before the change: its open height is read then, not at every render. */
// eslint-disable-next-line @eslint-react/no-class-component -- React only provides getSnapshotBeforeUpdate on class components
class Settle extends Component<{ answered: boolean; card: RefObject<HTMLElement | null> }> {
  getSnapshotBeforeUpdate(prev: Readonly<{ answered: boolean }>) {
    return this.props.answered && !prev.answered ? (this.props.card.current?.offsetHeight ?? null) : null;
  }
  componentDidUpdate(_prev: unknown, _state: unknown, from: number | null) {
    const el = this.props.card.current;
    if (!from || !el) return;
    // the card's corners go from the open card's radius to the folded line's (tokens, read here:
    // keyframes take no var())
    const css = getComputedStyle(el);
    animate(
      el,
      [
        { height: `${from}px`, borderRadius: css.getPropertyValue("--decision-radius") },
        { height: `${el.offsetHeight}px`, borderRadius: css.getPropertyValue("--decision-answered-radius") },
      ],
      "shift",
      "flow",
    );
    const line = el.querySelector(".decision-done");
    reveal(line);
    iconMotion(line?.querySelector("svg"), true);
  }
  render() {
    return null;
  }
}

function AnsweredDecision({
  m,
  choice,
  reply,
  names,
  heading,
  cardRef,
}: {
  m: Message;
  choice?: string;
  reply?: string;
  names: Set<string>;
  heading: "h2" | "h3";
  cardRef: RefObject<(HTMLElement & HTMLDetailsElement) | null>;
}) {
  const { t } = useTranslation("chat");
  const ask = m.ask;
  const Heading = heading;
  const answer = ask?.options.find((o) => o.id === choice)?.label ?? reply?.trim();
  const [question, context] = ask ? split(askPrompt(m)) : ["", ""];
  const summaryQuestion = ask ? plain(question, true) : plain(m.text).split("\n")[0]?.trim();
  const answerText = answer ? plain(answer) : "";

  // the question, its options and the whole answer stay one click away
  return (
    <details className="decision answered" ref={cardRef}>
      <summary>
        <span className="decision-done">
          <span className="decision-done-icon">
            <Icon name="done" size={16} />
          </span>
          {summaryQuestion ? (
            <span className="decision-done-copy">
              <span className="decision-done-q clip">{summaryQuestion}</span>
              <span className="decision-done-sep" aria-hidden="true">
                ·
              </span>
              <span className="decision-done-a clip">{answerText || t("decision.answered")}</span>
            </span>
          ) : (
            <span className="clip">
              {answerText ? t("decision.answeredWith", { choice: answerText }) : t("decision.answered")}
            </span>
          )}
        </span>
        <Icon name="chevron-right" size={14} />
      </summary>
      <div className="decision-body answer-body">
        {ask ? (
          <>
            <Heading className="md-block">{plain(question, true)}</Heading>
            {context && <MarkdownBody text={context} names={names} />}
            <ol className="md-block answer-options" type="A">
              {ask.options.map((o) => (
                <li key={o.id}>
                  {o.label}
                  {o.id === ask.recommended && <small>{t("decision.recommended")}</small>}
                </li>
              ))}
            </ol>
          </>
        ) : (
          <MarkdownBody text={m.text} names={names} />
        )}
        {answer && (
          <div className="answer-given">
            <small>{t("decision.yourAnswer")}</small>
            <MarkdownBody text={answer} names={names} />
          </div>
        )}
      </div>
    </details>
  );
}

function DecisionFooter({
  ask,
  entryRef,
  text,
  busy,
  ready,
  words,
  onTextChange,
  onConfirm,
}: {
  ask: Ask | null | undefined;
  entryRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  busy: boolean;
  ready: boolean;
  words: string;
  onTextChange: (nextText: string) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("chat");
  return (
    <div className="decision-foot" inert={busy}>
      <label className="decision-entry">
        <textarea
          ref={entryRef}
          className="decision-reply"
          rows={1}
          value={text}
          placeholder={t(ask ? "decision.otherReply" : "decision.reply")}
          aria-label={t(ask ? "decision.otherReply" : "decision.reply")}
          onChange={(e) => onTextChange(e.target.value)}
          onKeyDown={(e) => {
            // a decision cannot be taken back: Enter is a new line, Ctrl/⌘+Enter confirms (never
            // while an input method is choosing a word)
            if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (words) onConfirm();
          }}
        />
      </label>
      <button
        type="button"
        className="btn primary"
        disabled={!ready}
        onClick={onConfirm}
        {...tip(t("decision.confirmKey", { key: isMac ? "⌘" : "Ctrl" }))}
      >
        {busy && <Icon name="stage-active" size={15} />}
        {busy ? t("decision.sending") : t("decision.confirm")}
      </button>
    </div>
  );
}

function DecisionChoices({
  ask,
  picked,
  busy,
  onPick,
}: {
  ask: Ask;
  picked: string | null;
  busy: boolean;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation("chat");
  const useGrid = ask.options.length === 2 && ask.options.every((o) => o.label.length <= 16);
  return (
    <div
      className={`choices${useGrid ? " choices--grid" : ""}`}
      inert={busy}
      role="radiogroup"
      aria-label={t("decision.options")}
    >
      {ask.options.map((o, i) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          className="choice"
          aria-checked={picked === o.id}
          onClick={() => onPick(o.id)}
        >
          <span className="choice-letter">{String.fromCharCode(65 + i)}</span>
          <span className="choice-label">{o.label}</span>
          {o.id === ask.recommended && <small>{t("decision.recommended")}</small>}
          <span className="choice-mark" aria-hidden="true">
            <Icon name="check" size={14} />
          </span>
        </button>
      ))}
    </div>
  );
}

function OpenDecision({
  m,
  groupId,
  names,
  heading,
  cardRef,
  onAnswered,
}: {
  m: Message;
  groupId: number;
  names: Set<string>;
  heading: "h2" | "h3";
  cardRef: RefObject<(HTMLElement & HTMLDetailsElement) | null>;
  onAnswered?: (choice?: string, reply?: string) => void;
}) {
  const { t } = useTranslation("chat");
  const api = useStore((s) => s.api);
  const [{ picked, text }, setDraft] = useDecisionDraft(groupId, m.id);
  const [busy, setBusy] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const entry = useRef<HTMLTextAreaElement>(null);
  const ask = m.ask;
  const Heading = heading;

  // Keep textarea height in sync with restored or shared text where field-sizing is not supported.
  useLayoutEffect(() => {
    if (sizesItself) return;
    const el = entry.current;
    if (!el) return;
    if (!text) {
      el.style.removeProperty("height");
      return;
    }
    el.style.height = "";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  // the answer: the words typed in the card, else the option picked (each clears the other)
  const words = text.trim();
  const ready = !!words || !!picked;
  const confirm = async () => {
    if (!api || !ready || busy) return;
    setBusy(true);
    try {
      // typed words go out as a reply to the decision, as the composer's reply mode sent them
      await (words
        ? api.post(groupId, words, { reply_to: m.id })
        : api.post(groupId, "", { reply_to: m.id, choice: picked! }));
      clearDecisionDraft(groupId, m.id);
      onAnswered?.(words ? undefined : (picked ?? undefined), words || undefined);
    } catch (e) {
      actions.fail(errorText(e));
      setBusy(false);
    }
  };

  const [question, context] = ask ? split(askPrompt(m)) : ["", ""];
  const canFold = !!ask && !!context && foldable(context);
  const foot = (
    <DecisionFooter
      ask={ask}
      entryRef={entry}
      text={text}
      busy={busy}
      ready={ready}
      words={words}
      onTextChange={(nextText) => setDraft({ text: nextText, picked: nextText ? null : picked })}
      onConfirm={() => void confirm()}
    />
  );

  return (
    <section className="decision open" ref={cardRef} aria-busy={busy} aria-label={t("decision.label")}>
      <div className="decision-heading">
        <span className="decision-status">
          <Icon name="beacon" size={16} />
          {t("decision.waiting")}
        </span>
        {canFold && (
          <button
            type="button"
            className="decision-explain"
            aria-expanded={showContext}
            onClick={() => setShowContext((v) => !v)}
          >
            {t("decision.more")}
            <Icon name="chevron-down" size={12} />
          </button>
        )}
      </div>
      {ask ? (
        <>
          <Heading>{plain(question, true)}</Heading>
          {context && (!canFold || showContext) && (
            <div className="decision-body">
              <MarkdownBody text={context} names={names} />
            </div>
          )}
          <div className="decision-answers">
            <DecisionChoices
              ask={ask}
              picked={picked}
              busy={busy}
              onPick={(id) => {
                setDraft({ picked: id, text: "" });
                entry.current?.style.removeProperty("height");
              }}
            />
            {foot}
          </div>
        </>
      ) : (
        <>
          <div className="decision-text">
            <MarkdownBody text={m.text} names={names} />
          </div>
          <div className="decision-answers">{foot}</div>
        </>
      )}
    </section>
  );
}

export function Decision({
  m,
  groupId,
  waiting,
  choice,
  reply,
  names,
  heading = "h3",
  onAnswered,
}: {
  m: Message;
  groupId: number;
  /** Still among the open decisions. */
  waiting: boolean;
  /** The option the boss picked (a later message's `answer`), when known. */
  choice?: string;
  /** The boss's answer in words (their reply to it), when not an option. */
  reply?: string;
  names: Set<string>;
  /** Heading tag for the question ("h3" in chat stream, "h2" in cross-group inbox). */
  heading?: "h2" | "h3";
  /** Optional hook called right after the boss's answer is posted. */
  onAnswered?: (choice?: string, reply?: string) => void;
}) {
  const card = useRef<HTMLElement & HTMLDetailsElement>(null);
  const answered = !waiting || choice !== undefined;

  useEffect(() => {
    if (answered) clearDecisionDraft(groupId, m.id);
  }, [answered, groupId, m.id]);

  return (
    <>
      {answered ? (
        <AnsweredDecision m={m} choice={choice} reply={reply} names={names} heading={heading} cardRef={card} />
      ) : (
        <OpenDecision m={m} groupId={groupId} names={names} heading={heading} cardRef={card} onAnswered={onAnswered} />
      )}
      <Settle answered={answered} card={card} />
    </>
  );
}
