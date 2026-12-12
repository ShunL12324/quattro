// A unified diff as design/'s code snippet (design/js/inspect.js diff): 差异 shows removed and added
// lines as blocks, 修改前 and 修改后 show one side as plain text, and 分栏 puts each removal beside
// its addition. Switching rolls the line count and lets the shown blocks arrive; splitting moves
// every block from where it was.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { animate, cascade, roll } from "../../design/motion";
import { Seg } from "../../ui/Seg";

type Mode = "compare" | "before" | "after";
/** A run of lines: unchanged, removed or added, a hunk's place, or the file it belongs to. */
type Block = { kind: "ctx" | "del" | "add" | "hunk" | "file"; text: string; lines: number };

const FILE_HEAD = /^(diff |index |new file|deleted file|similarity|rename |old mode|new mode|Binary files)/;

/** Splits a unified diff into runs of the same kind (one block per run). */
function parse(text: string): Block[] {
  const out: Block[] = [];
  const push = (kind: Block["kind"], line: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind && (kind === "ctx" || kind === "del" || kind === "add")) {
      last.text += "\n" + line;
      last.lines++;
    } else out.push({ kind, text: line, lines: 1 });
  };
  for (const line of text.replace(/\n$/, "").split("\n")) {
    if (line.startsWith("+++ ")) push("file", line.slice(4).replace(/^b\//, ""));
    else if (line.startsWith("--- ") || FILE_HEAD.test(line)) continue;
    else if (line.startsWith("@@")) push("hunk", line.replace(/^@@ [^@]* @@ ?/, ""));
    else if (line.startsWith("+")) push("add", line.slice(1));
    else if (line.startsWith("-")) push("del", line.slice(1));
    else if (line.startsWith("\\")) continue;
    else push("ctx", line.slice(1));
  }
  return out;
}

const shows = (b: Block, mode: Mode) =>
  b.kind === "file" ||
  b.kind === "hunk" ||
  b.kind === "ctx" ||
  (mode !== "after" && b.kind === "del") ||
  (mode !== "before" && b.kind === "add");

export function Diff({ text }: { text: string }) {
  const { t } = useTranslation("changes");
  const blocks = useMemo(() => parse(text), [text]);
  const [mode, setMode] = useState<Mode>("compare");
  const [split, setSplit] = useState(false);
  const pre = useRef<HTMLPreElement>(null);
  const count = useRef<HTMLSpanElement>(null);
  const first = useRef<Map<Element, DOMRect> | null>(null);
  const hasBoth = blocks.some((b) => b.kind === "del") && blocks.some((b) => b.kind === "add");
  const shown = blocks.filter((b) => shows(b, mode));
  const lines = shown.reduce((n, b) => n + (b.kind === "ctx" || b.kind === "del" || b.kind === "add" ? b.lines : 0), 0);

  useLayoutEffect(() => {
    if (count.current) roll(count.current, lines);
  }, [lines]);
  // a mode change: the blocks now shown arrive one after another
  const changed = useRef(false);
  useLayoutEffect(() => {
    if (!changed.current) return;
    changed.current = false;
    if (pre.current) cascade([...pre.current.children].slice(0, 24));
  }, [mode]);
  // splitting: every block moves from its old place to its new one
  useLayoutEffect(() => {
    const before = first.current;
    if (!before || !pre.current) return;
    first.current = null;
    for (const el of pre.current.children) {
      const was = before.get(el);
      if (!was) continue;
      const now = el.getBoundingClientRect();
      animate(
        el,
        [
          { translate: `${was.x - now.x}px ${was.y - now.y}px`, opacity: 0.4 },
          { translate: "none", opacity: 1 },
        ],
        "shift",
        "flow",
      );
    }
  }, [split]);

  if (!text.trim()) return <div className="diff-empty">{t("noDiff")}</div>;

  const toggleSplit = () => {
    if (pre.current) first.current = new Map([...pre.current.children].map((el) => [el, el.getBoundingClientRect()]));
    setSplit((s) => !s);
  };
  const sideBySide = split && mode === "compare";
  return (
    <div className="snippet">
      <Seg<Mode>
        fill
        small
        value={mode}
        onChange={(m) => {
          changed.current = true;
          setMode(m);
        }}
        options={[
          { value: "compare", label: t("mode.compare") },
          { value: "before", label: t("mode.before") },
          { value: "after", label: t("mode.after") },
        ]}
      />
      <div className="snippet-bar">
        <small>
          <span className="lines" ref={count} />
          {t("lines", { count: lines })}
        </small>
        <span className="grow" />
        {mode === "compare" && hasBoth && (
          <button type="button" className="btn mini ghost" aria-pressed={split} onClick={toggleSplit}>
            <Icon name="panel" size={14} />
            {split ? t("join") : t("split")}
          </button>
        )}
      </div>
      <pre ref={pre} className={`diff ${mode === "compare" ? "" : "single"} ${sideBySide ? "split" : ""}`}>
        {shown.map((b, i) => (
          <span key={i} className={`diff-${b.kind}`}>
            {b.text || " "}
          </span>
        ))}
      </pre>
    </div>
  );
}
