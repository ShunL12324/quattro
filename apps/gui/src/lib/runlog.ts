// Turns a member's run log into readable steps: commands with their output, files read or edited,
// messages, errors. The daemon writes what each engine reports: Claude Code transcript lines,
// Codex app-server notifications, Antigravity ACP updates, plus its own "--- … ---" markers (a
// message that arrived mid-turn is "--- live input ---" followed by its text). Lines that are not
// recognised are kept as plain text, so nothing is hidden.
import i18n from "../i18n";
import { activityLabel, toolKind } from "./format";

export interface RunStep {
  kind: "cmd" | "edit" | "read" | "say" | "text" | "error" | "done" | "raw" | "input";
  title: string;
  detail?: string;
  failed?: boolean;
  /** The file an edit step changed. */
  path?: string;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "\n…" : s);
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** Text of a tool result (a string, or a list of {type:"text"} parts). */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => str(obj(p).text)).join("");
  return str(content);
}

/** A step for a tool call, from its name and arguments (Claude Code and Antigravity name them differently). */
function toolStep(name: string, input: Obj): RunStep {
  const arg = str(
    Object.entries(input).find(
      ([k, v]) =>
        typeof v === "string" &&
        /^(command|commandline|cmd|file_?path|absolutepath|path|pattern|url|query|description)$/i.test(k),
    )?.[1] ?? "",
  );
  const tool = toolKind(name);
  const kind: RunStep["kind"] = /quattro(\.exe)?\s+say\b/.test(arg)
    ? "say"
    : tool === "edit"
      ? "edit"
      : tool === "read"
        ? "read"
        : "cmd";
  return {
    kind,
    title: kind === "cmd" ? `${name}: ${clip(arg, 300)}` : activityLabel(`${name}: ${arg}`),
    ...(kind === "edit" && arg ? { path: arg } : {}),
  };
}

/** A Codex command as written, without the shell it runs in (`"…pwsh.exe" -Command '…'`): its
 *  parsed actions leave that out. */
function codexCommand(item: Obj): RunStep {
  const actions = Array.isArray(item.commandActions) ? item.commandActions.map((a) => str(obj(a).command)) : [];
  const command = actions.filter(Boolean).join(" && ") || str(item.command);
  return { kind: /quattro(\.exe)?\s+say\b/.test(command) ? "say" : "cmd", title: command };
}

export function readableRun(log: string): RunStep[] {
  const steps: RunStep[] = [];
  const pending = new Map<string, RunStep>(); // tool call id -> its step, to attach the result
  let input: RunStep | null = null; // a message that arrived mid-turn, its lines being collected
  let said: RunStep | null = null; // Antigravity's message, arriving in chunks
  for (const line of log.split(/\r?\n/)) {
    const t = line.trim();
    if (t === "--- live input ---") {
      input = { kind: "input", title: "" };
      steps.push(input);
      continue;
    }
    if (!t.startsWith("{")) {
      if (input) {
        input.title = input.title ? `${input.title}\n${line}` : line;
        continue;
      }
      // the daemon's own markers stay out of the steps; anything else is kept as is
      if (t && !t.startsWith("---")) steps.push({ kind: "raw", title: clip(t, 400) });
      continue;
    }
    input = null;
    let o: Obj;
    try {
      o = obj(JSON.parse(t));
    } catch {
      steps.push({ kind: "raw", title: clip(t, 400) });
      continue;
    }
    const type = str(o.type);
    const method = str(o.method);
    const params = obj(o.params);

    // ---- Claude Code (its session transcript)
    if (type === "assistant" || type === "user") {
      const content = obj(o.message).content;
      if (!Array.isArray(content)) continue; // the prompt itself: shown above the steps
      for (const part of content.map(obj)) {
        if (part.type === "text" && type === "assistant" && str(part.text).trim())
          steps.push({ kind: "text", title: str(part.text).trim() });
        if (part.type === "tool_use") {
          const step = toolStep(str(part.name), obj(part.input));
          steps.push(step);
          pending.set(str(part.id), step);
        }
        if (part.type === "tool_result") {
          const step = pending.get(str(part.tool_use_id));
          const text = resultText(part.content).trim();
          if (step && text && step.kind !== "read") step.detail = clip(text, 2000);
          if (step && part.is_error) step.failed = true;
        }
      }
      continue;
    }

    // ---- Codex (app-server notifications)
    // a command shows from when it starts; its output joins it when it completes
    if (method === "item/started" && str(obj(params.item).type) === "commandExecution") {
      const step = codexCommand(obj(params.item));
      steps.push(step);
      pending.set(str(obj(params.item).id), step);
      continue;
    }
    if (method === "item/completed") {
      const item = obj(params.item);
      const it = str(item.type);
      if (it === "commandExecution") {
        const code = item.exitCode;
        let step = pending.get(str(item.id));
        if (!step) steps.push((step = codexCommand(item)));
        step.detail = clip(str(item.aggregatedOutput).trim(), 2000) || undefined;
        step.failed = typeof code === "number" && code !== 0;
      } else if (it === "fileChange") {
        for (const c of (item.changes as unknown[] | undefined) ?? []) {
          const kind = str(obj(obj(c).kind).type);
          steps.push({
            kind: "edit",
            path: str(obj(c).path),
            title: i18n.t(
              kind === "add"
                ? "activity:log.added"
                : kind === "delete"
                  ? "activity:log.deleted"
                  : "activity:log.changed",
              { path: str(obj(c).path) },
            ),
          });
        }
      } else if (it === "agentMessage" && str(item.text).trim()) {
        steps.push({ kind: "text", title: str(item.text).trim() });
      }
      continue;
    }
    if (method === "turn/completed") {
      const turn = obj(params.turn);
      const status = str(turn.status);
      if (status === "completed") steps.push({ kind: "done", title: i18n.t("activity:log.turnDone") });
      else if (status === "failed")
        steps.push({
          kind: "error",
          title: i18n.t("activity:log.turnFailed", { error: str(obj(turn.error).message) }),
        });
      continue;
    }
    if (method === "error" && params.willRetry !== true) {
      steps.push({ kind: "error", title: str(obj(params.error).message) });
      continue;
    }

    // ---- Antigravity (ACP session updates)
    if (method === "session/update") {
      const u = obj(params.update);
      const kind = str(u.sessionUpdate);
      if (kind === "tool_call") {
        const step = toolStep(str(u.name ?? u.title), obj(u.args ?? u.rawInput));
        steps.push(step);
        pending.set(str(u.toolCallId), step);
        said = null;
      } else if (kind === "tool_call_update" && u.status === "failed") {
        const step = pending.get(str(u.toolCallId));
        if (step) step.failed = true;
      } else if (kind === "agent_message_chunk") {
        const text = str(obj(u.content).text);
        if (!said) {
          said = { kind: "text", title: "" };
          steps.push(said);
        }
        said.title += text;
      }
      continue;
    }
  }
  // a reply that came only as whitespace chunks says nothing
  return steps.filter((s) => s.kind !== "text" || s.title.trim());
}
