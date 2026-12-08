// The last few lines of what a working owner is doing, under its card: tool calls as the engine
// names them, their output and the text it writes, read from the tail of its running turn's log
// and refreshed as its activity changes. Until the log is read, the current step alone.
import { useEffect, useRef, useState } from "react";

import { activityLabel } from "../../lib/format";
import { readableRun } from "../../lib/runlog";
import { useStore } from "../../lib/store";

/** How many lines the card shows. */
const SHOWN = 2;
/** Log lines read from the end of the turn's log (each is one engine event). */
const TAIL = 60;
/** At most one read per this many ms while the activity changes. */
const EVERY_MS = 1500;

interface Line {
  kind: "tool" | "out" | "text";
  text: string;
}

/** The steps of a log tail as lines: each tool call, the last lines of its output, the text written. */
function linesOf(log: string): Line[] {
  const out: Line[] = [];
  const split = (s: string) =>
    s
      .split(/\r?\n/)
      .map((l) => l.trim())
      // lines with nothing to read (a lone "^" or "…", a rule of dashes) are left out
      .filter((l) => /[\p{L}\p{N}]/u.test(l));
  for (const step of readableRun(log)) {
    if (step.kind === "raw" || step.kind === "input" || step.kind === "done") continue;
    if (step.kind === "text" || step.kind === "error") {
      for (const l of split(step.title).slice(-SHOWN)) out.push({ kind: "text", text: l });
      continue;
    }
    out.push({ kind: "tool", text: split(step.title)[0] ?? "" });
    for (const l of split(step.detail ?? "").slice(-2)) out.push({ kind: "out", text: l });
  }
  const tail = out.slice(-SHOWN);
  // the tool call is the line that says most: when its output pushed it out, it stays on top
  if (tail[0]?.kind === "out") {
    const tool = out
      .slice(0, out.length - SHOWN)
      .reverse()
      .find((l) => l.kind === "tool");
    if (tool) return [tool, ...tail.slice(-(SHOWN - 1))];
  }
  return tail;
}

export function LivePeek({ groupId, member, activity }: { groupId: number; member: string; activity: string }) {
  const api = useStore((s) => s.api)!;
  const [lines, setLines] = useState<Line[]>([]);
  const last = useRef(0);
  const runId = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    const read = async () => {
      last.current = Date.now();
      try {
        if (runId.current === null) {
          const runs = await api.runs(groupId, member);
          runId.current = runs.find((r) => r.status === "running")?.id ?? null;
        }
        if (runId.current === null) return;
        const log = await api.runLog(runId.current, TAIL);
        if (live) setLines(linesOf(log));
      } catch {
        // the turn just ended (or the log is not there yet): the next activity reads again
        runId.current = null;
      }
    };
    const timer = setTimeout(read, Math.max(0, last.current + EVERY_MS - Date.now()));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, groupId, member, activity]);

  const shown: Line[] = lines.length ? lines : [{ kind: "tool", text: activityLabel(activity) }];
  return (
    <span className="live-peek" title={activity || undefined}>
      {shown.map((l, i) => (
        // keyed by content: a line moving up keeps its node, only new ones fade in
        <span
          key={`${l.kind}:${l.text}:${shown.slice(0, i).filter((x) => x.text === l.text).length}`}
          className={`live-line live-line--${l.kind}`}
        >
          {l.text}
        </span>
      ))}
    </span>
  );
}
