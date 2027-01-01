// A decision the lead asks the boss for (Silver design/css/decision.css .decision-stack):
// the heading row (Waiting for you + optional right-side Details toggle), question, one column of
// options A/B… with radio marks and Recommended right after the option it is for, a full-width reply entry (typing
// there and picking an option exclude each other: one answer) and one primary Confirm answer button.
// Once answered it folds into one line in place with the settle animation; expanding it shows that
// line's question in full and, below it, the context, the options and the answer, each once.
import { Component, type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  answeredBelow,
  names,
  cardRef,
}: {
  m: Message;
  choice?: string;
  reply?: string;
  answeredBelow?: boolean;
  names: Set<string>;
  cardRef: RefObject<(HTMLElement & HTMLDetailsElement) | null>;
}) {
  const { t } = useTranslation("chat");
  const ask = m.ask;
  const chosen = ask?.options.find((o) => o.id === choice);
  const typed = chosen ? undefined : reply?.trim();
  const answer = chosen?.label ?? typed;
  const [question, context] = split(ask ? askPrompt(m) : m.text);
  const summaryQuestion = ask ? plain(question, true) : plain(m.text).split("\n")[0]?.trim();
  const answerText = answer ? plain(answer) : "";
  const withoutWords = t(answeredBelow ? "decision.answeredBelow" : "decision.answered");
  // the line names the question already; a first line it cannot show as written (a link) stays below
  const body = ask || question.trim() === summaryQuestion ? context : m.text;

  // the whole question, its options and the whole answer stay one click away
  return (
    <details className="decision answered" data-below={answeredBelow && !answer ? "" : undefined} ref={cardRef}>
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
              <span className="decision-done-a clip">{answerText || withoutWords}</span>
            </span>
          ) : (
            <span className="clip">
              {answerText ? t("decision.answeredWith", { choice: answerText }) : withoutWords}
            </span>
          )}
        </span>
        <Icon name="chevron-right" size={14} />
      </summary>
      <div className="decision-body answer-body">
        {body && <MarkdownBody text={body} names={names} />}
        {!!ask?.options.length && (
          <ol className="md-block answer-options" type="A">
            {ask.options.map((o) => (
              <li key={o.id} className={o === chosen ? "answer-given" : undefined}>
                {o.label}
                {o === chosen && <small>{t("decision.yourAnswer")}</small>}
                {o.id === ask.recommended && <small>{t("decision.recommended")}</small>}
              </li>
            ))}
          </ol>
        )}
        {typed && (
          <div className="answer-given">
            <small>{t("decision.yourAnswer")}</small>
            <MarkdownBody text={typed} names={names} />
          </div>
        )}
      </div>
    </details>
  );
}

function DecisionFooter({
  hasChoices,
  entryRef,
  text,
  busy,
  ready,
  words,
  onTextChange,
  onConfirm,
}: {
  hasChoices: boolean;
  entryRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  busy: boolean;
  ready: boolean;
  words: string;
  onTextChange: (nextText: string) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("chat");
  const placeholder = t(hasChoices ? "decision.otherReply" : "decision.reply");
  return (
    <div className="decision-foot" inert={busy}>
      <label className="decision-entry">
        <textarea
          ref={entryRef}
          className="decision-reply"
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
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
        disabled={!ready || busy}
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
  const groupRef = useRef<HTMLDivElement>(null);
  const pickedIndex = ask.options.findIndex((o) => o.id === picked);
  const focusIndex = pickedIndex >= 0 ? pickedIndex : 0;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (busy || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    const delta =
      e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!delta || !ask.options.length) return;
    e.preventDefault();
    const buttons = [...(groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    const current = buttons.indexOf(e.target as HTMLButtonElement);
    const base = current >= 0 ? current : focusIndex;
    const next = (base + delta + ask.options.length) % ask.options.length;
    onPick(ask.options[next].id);
    buttons[next]?.focus({ preventScroll: true });
  };

  return (
    // eslint-disable-next-line jsx-a11y-x/interactive-supports-focus -- WAI-ARIA radiogroup handles arrow keys bubbling from focused role="radio" buttons
    <div
      ref={groupRef}
      className="choices"
      inert={busy}
      role="radiogroup"
      aria-label={t("decision.options")}
      onKeyDown={onKeyDown}
    >
      {ask.options.map((o, i) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          className="choice"
          aria-checked={picked === o.id}
          tabIndex={i === focusIndex ? 0 : -1}
          onClick={() => onPick(o.id)}
        >
          <span className="radio-dot" aria-hidden="true" />
          <span className="choice-letter">{String.fromCharCode(65 + i)}</span>
          <span className="choice-label">{o.label}</span>
          {o.id === ask.recommended && <small>{t("decision.recommended")}</small>}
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
  const hasChoices = !!ask?.options.length;
  const foot = (
    <DecisionFooter
      hasChoices={hasChoices}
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
    <section className="decision open decision-stack" ref={cardRef} aria-busy={busy} aria-label={t("decision.label")}>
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
            {hasChoices && (
              <DecisionChoices
                ask={ask}
                picked={picked}
                busy={busy}
                onPick={(id) => {
                  setDraft({ picked: id, text: "" });
                  entry.current?.style.removeProperty("height");
                }}
              />
            )}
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
  answeredBelow,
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
  /** They answered in words, and their own message with them stands below: the line only says so. */
  answeredBelow?: boolean;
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
        <AnsweredDecision
          m={m}
          choice={choice}
          reply={reply}
          answeredBelow={answeredBelow}
          names={names}
          cardRef={card}
        />
      ) : (
        <OpenDecision m={m} groupId={groupId} names={names} heading={heading} cardRef={card} onAnswered={onAnswered} />
      )}
      <Settle answered={answered} card={card} />
    </>
  );
}
