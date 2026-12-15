// A decision the lead asks the boss for (design/js/pages/main.js decision(), choreography.js respond()):
// the question, its options A/B… with the recommended one marked, a 其他回复 entry in the card (typing
// there and picking an option exclude each other: one answer) and 确认答复. Once answered it folds into one line in place (the answer cut to fit); expanding it shows
// the question, its options and the whole answer. A decision without options (`ask` null, older ones)
// shows its whole text and the same entry (回复), and once answered only what is known: no options are guessed.
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { iconMotion } from "../../design/helpers";
import { animate, reveal } from "../../design/motion";
import { type Card, errorText, type Message } from "../../lib/api";
import { sizesItself } from "../../lib/fieldSizing";
import { askPrompt, plain } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { MarkdownBody } from "./Markdown";

/** Supplementary text that can fold behind 查看说明: plain prose only. Anything with pictures, links,
 *  lists or tables may carry the consequences or the evidence, so it stays in view (design: fold only a
 *  clearly separate note, keep the whole text otherwise). */
const foldable = (context: string) => !/!\[|\]\(|^\s*([-*+]|\d+[.)]|\|)\s/m.test(context);

/** The question (its first line, or first question in it) and the context after it. */
function split(prompt: string): [string, string] {
  const text = prompt.trim();
  const nl = text.indexOf("\n");
  if (nl > 0) return [text.slice(0, nl), text.slice(nl + 1).trim()];
  const q = /^(.+?[?？])\s*(\S[\s\S]*)$/.exec(text);
  return q ? [q[1], q[2]] : [text, ""];
}

export function Decision({
  m,
  groupId,
  waiting,
  choice,
  reply,
  names,
  cards,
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
  cards: Card[];
}) {
  const { t } = useTranslation("chat");
  const api = useStore((s) => s.api);
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const card = useRef<HTMLElement & HTMLDetailsElement>(null);
  const entry = useRef<HTMLTextAreaElement>(null);
  const openHeight = useRef(0);
  const ask = m.ask;
  const answered = !waiting || choice !== undefined;

  // answered while on screen: the card settles into its one line (design's respond())
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    if (!answered) {
      openHeight.current = el.offsetHeight;
      return;
    }
    if (!openHeight.current) return;
    const from = openHeight.current;
    openHeight.current = 0;
    animate(
      el,
      [
        { height: `${from}px`, borderRadius: "24px" },
        { height: `${el.offsetHeight}px`, borderRadius: "18px" },
      ],
      "shift",
      "flow",
    );
    const line = el.querySelector(".decision-done");
    reveal(line);
    iconMotion(line?.querySelector("svg"), true);
  });

  if (answered) {
    const answer = ask?.options.find((o) => o.id === choice)?.label ?? reply?.trim();
    const [question, context] = ask ? split(askPrompt(m)) : ["", ""];
    const line = (
      <span className="decision-done">
        <Icon name="check" size={16} />
        <span className="clip">
          {answer ? t("decision.answeredWith", { choice: plain(answer) }) : t("decision.answered")}
        </span>
      </span>
    );
    // the question, its options and the whole answer stay one click away
    return (
      <details className="decision answered" ref={card}>
        <summary>
          {line}
          <Icon name="chevron-right" size={14} />
        </summary>
        <div className="decision-body answer-body">
          {ask ? (
            <>
              <h3>{plain(question, true)}</h3>
              {context && <MarkdownBody text={context} names={names} cards={cards} />}
              <ol className="answer-options" type="A">
                {ask.options.map((o) => (
                  <li key={o.id}>
                    {o.label}
                    {o.id === ask.recommended && <small>{t("decision.recommended")}</small>}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <MarkdownBody text={m.text} names={names} cards={cards} />
          )}
          {answer && (
            <div className="answer-given">
              <small>{t("decision.yourAnswer")}</small>
              <MarkdownBody text={answer} names={names} cards={cards} />
            </div>
          )}
        </div>
      </details>
    );
  }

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
    } catch (e) {
      actions.fail(errorText(e));
      setBusy(false);
    }
  };
  const foot = (
    <div className="decision-foot" inert={busy}>
      <label className="decision-entry">
        <Icon name="edit" />
        <textarea
          ref={entry}
          className="decision-reply"
          rows={1}
          value={text}
          placeholder={t(ask ? "decision.otherReply" : "decision.reply")}
          aria-label={t(ask ? "decision.otherReply" : "decision.reply")}
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value) setPicked(null);
            // grows with what is typed, up to four lines (then it scrolls); by script only where
            // field-sizing is not supported
            if (sizesItself) return;
            const el = e.target;
            el.style.height = "";
            el.style.height = `${el.scrollHeight}px`;
          }}
          onKeyDown={(e) => {
            // Enter sends, Shift+Enter is a new line; never while an input method is choosing a word
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (words) void confirm();
          }}
        />
      </label>
      <button type="button" className="btn" disabled={!ready} onClick={confirm}>
        <Icon name={busy ? "stage-active" : "send"} size={16} />
        {busy ? t("decision.sending") : t("decision.confirm")}
      </button>
    </div>
  );
  const [question, context] = ask ? split(askPrompt(m)) : ["", ""];
  return (
    <section className="decision open" ref={card} aria-busy={busy} aria-label={t("decision.label")}>
      <span className="attention">
        <Icon name="beacon" size={16} />
        {t("decision.waiting")}
      </span>
      {ask ? (
        <>
          <h3>{plain(question, true)}</h3>
          {context &&
            (foldable(context) ? (
              <details className="extra-info">
                <summary className="line">
                  <Icon name="chevron-right" size={14} />
                  {t("decision.more")}
                </summary>
                <div className="decision-body">
                  <MarkdownBody text={context} names={names} cards={cards} />
                </div>
              </details>
            ) : (
              <div className="decision-body">
                <MarkdownBody text={context} names={names} cards={cards} />
              </div>
            ))}
          <div className="decision-answers">
            <div className="choices" inert={busy} role="radiogroup" aria-label={t("decision.options")}>
              {ask.options.map((o, i) => (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  className="btn choice"
                  aria-checked={picked === o.id}
                  onClick={() => {
                    setPicked(o.id);
                    setText("");
                    entry.current?.style.removeProperty("height");
                  }}
                >
                  <span className="choice-letter">{String.fromCharCode(65 + i)}</span>
                  <span className="choice-label">{o.label}</span>
                  {o.id === ask.recommended && <small>{t("decision.recommended")}</small>}
                  <span className="choice-mark" aria-hidden="true">
                    <Icon name="check" />
                  </span>
                </button>
              ))}
            </div>
            {foot}
          </div>
        </>
      ) : (
        <>
          <div className="decision-text">
            <MarkdownBody text={m.text} names={names} cards={cards} />
          </div>
          <div className="decision-answers">{foot}</div>
        </>
      )}
    </section>
  );
}
