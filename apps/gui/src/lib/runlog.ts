// Turns a member's run log into readable steps: commands with their output, files read or edited,
// messages, errors. The daemon writes what each engine reports: Claude Code transcript lines,
// Codex app-server notifications, Antigravity ACP updates, plus its own "--- … ---" markers (a
// message that arrived mid-turn is "--- live input ---" followed by its text). Lines that are not
// recognised are kept as plain text, so nothing is hidden.
import i18n from "../i18n";
import { activityLabel, toolKind } from "./format";

export interface RunStep {
  /** Stable identity within the run (engine tool/item id when present, else byte offset in the log). */
  key: string;
  kind: "cmd" | "edit" | "read" | "say" | "text" | "error" | "done" | "raw" | "input";
  title: string;
  detail?: string;
  failed?: boolean;
  /** The file an edit step changed. */
  path?: string;
}

type RunStepDraft = Omit<RunStep, "key">;

const utf8 = new TextEncoder();

/** Splits `log` into lines paired with each line's UTF-8 byte offset from `startOffset`. */
function linesWithOffset(log: string, startOffset: number): { line: string; offset: number }[] {
  const out: { line: string; offset: number }[] = [];
  let pos = 0;
  let byteOffset = startOffset;
  while (pos <= log.length) {
    const nl = log.indexOf("\n", pos);
    const end = nl === -1 ? log.length : nl;
    const raw = log.slice(pos, end);
    out.push({ line: raw.endsWith("\r") ? raw.slice(0, -1) : raw, offset: byteOffset });
    if (nl === -1) break;
    byteOffset += utf8.encode(log.slice(pos, nl + 1)).length;
    pos = nl + 1;
  }
  return out;
}

/** Collects parsed steps, giving each a unique stable key across prepends and appends. */
function stepRecorder() {
  const steps: RunStep[] = [];
  const seen = new Set<string>();
  const add = (step: RunStepDraft, offset: number, preferred?: string, sub = 0): RunStep => {
    const base = preferred && !seen.has(preferred) ? preferred : `at:${offset}:${sub}`;
    let key = base;
    for (let n = 1; seen.has(key); n++) key = `${base}#${n}`;
    seen.add(key);
    const full: RunStep = { key, ...step };
    steps.push(full);
    return full;
  };
  return { steps, add };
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
function toolStep(name: string, input: Obj): RunStepDraft {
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
function codexCommand(item: Obj): RunStepDraft {
  const actions = Array.isArray(item.commandActions) ? item.commandActions.map((a) => str(obj(a).command)) : [];
  const command = actions.filter(Boolean).join(" && ") || str(item.command);
  return { kind: /quattro(\.exe)?\s+say\b/.test(command) ? "say" : "cmd", title: command };
}

interface RunParserState {
  add: ReturnType<typeof stepRecorder>["add"];
  pending: Map<string, RunStep>;
  said: RunStep | null;
}

function parseClaudeMessage(state: RunParserState, o: Obj, type: string, offset: number): void {
  const content = obj(o.message).content;
  if (!Array.isArray(content)) return; // the prompt itself: shown above the steps
  for (let pi = 0; pi < content.length; pi++) {
    const part = obj(content[pi]);
    if (part.type === "text" && type === "assistant" && str(part.text).trim()) {
      state.add({ kind: "text", title: str(part.text).trim() }, offset, undefined, pi);
    } else if (part.type === "tool_use") {
      const id = str(part.id);
      const step = state.add(toolStep(str(part.name), obj(part.input)), offset, id ? `claude:${id}` : undefined, pi);
      state.pending.set(id, step);
    } else if (part.type === "tool_result") {
      const step = state.pending.get(str(part.tool_use_id));
      const text = resultText(part.content).trim();
      if (step && text && step.kind !== "read") step.detail = clip(text, 2000);
      if (step && part.is_error) step.failed = true;
    }
  }
}

function codexFileChangeTitle(kind: string, path: string): string {
  const key =
    kind === "add" ? "activity:log.added" : kind === "delete" ? "activity:log.deleted" : "activity:log.changed";
  return i18n.t(key, { path });
}

function parseCodexCompleted(state: RunParserState, item: Obj, offset: number): void {
  const it = str(item.type);
  const id = str(item.id);
  if (it === "commandExecution") {
    const code = item.exitCode;
    const step = state.pending.get(id) ?? state.add(codexCommand(item), offset, id ? `codex:${id}` : undefined);
    step.detail = clip(str(item.aggregatedOutput).trim(), 2000) || undefined;
    step.failed = typeof code === "number" && code !== 0;
  } else if (it === "fileChange") {
    const changes = (item.changes as unknown[] | undefined) ?? [];
    for (let ci = 0; ci < changes.length; ci++) {
      const c = obj(changes[ci]);
      const path = str(c.path);
      const kind = str(obj(c.kind).type);
      state.add(
        { kind: "edit", path, title: codexFileChangeTitle(kind, path) },
        offset,
        id ? `codex:${id}:${ci}` : undefined,
        ci,
      );
    }
  } else if (it === "agentMessage" && str(item.text).trim()) {
    state.add({ kind: "text", title: str(item.text).trim() }, offset, id ? `codex:${id}` : undefined);
  }
}

function parseCodexNotification(state: RunParserState, method: string, params: Obj, offset: number): boolean {
  // a command shows from when it starts; its output joins it when it completes
  if (method === "item/started" && str(obj(params.item).type) === "commandExecution") {
    const item = obj(params.item);
    const id = str(item.id);
    const step = state.add(codexCommand(item), offset, id ? `codex:${id}` : undefined);
    state.pending.set(id, step);
    return true;
  }
  if (method === "item/completed") {
    parseCodexCompleted(state, obj(params.item), offset);
    return true;
  }
  if (method === "turn/completed") {
    const turn = obj(params.turn);
    const status = str(turn.status);
    if (status === "completed") state.add({ kind: "done", title: i18n.t("activity:log.turnDone") }, offset);
    else if (status === "failed")
      state.add(
        { kind: "error", title: i18n.t("activity:log.turnFailed", { error: str(obj(turn.error).message) }) },
        offset,
      );
    return true;
  }
  if (method === "error" && params.willRetry !== true) {
    state.add({ kind: "error", title: str(obj(params.error).message) }, offset);
    return true;
  }
  return false;
}

function parseAgyUpdate(state: RunParserState, params: Obj, offset: number): void {
  const u = obj(params.update);
  const kind = str(u.sessionUpdate);
  if (kind === "tool_call") {
    const id = str(u.toolCallId);
    const step = state.add(
      toolStep(str(u.name ?? u.title), obj(u.args ?? u.rawInput)),
      offset,
      id ? `agy:${id}` : undefined,
    );
    state.pending.set(id, step);
    state.said = null;
  } else if (kind === "tool_call_update" && u.status === "failed") {
    const step = state.pending.get(str(u.toolCallId));
    if (step) step.failed = true;
  } else if (kind === "agent_message_chunk") {
    const text = str(obj(u.content).text);
    if (!state.said) state.said = state.add({ kind: "text", title: "" }, offset);
    state.said.title += text;
  }
}

export function readableRun(log: string, startOffset = 0): RunStep[] {
  const { steps, add } = stepRecorder();
  // tool call id -> its step, to attach the result; said holds Antigravity's message arriving in chunks
  const parser: RunParserState = { add, pending: new Map<string, RunStep>(), said: null };
  let input: RunStep | null = null; // a message that arrived mid-turn, its lines being collected
  for (const { line, offset } of linesWithOffset(log, startOffset)) {
    const t = line.trim();
    if (t === "--- live input ---") {
      input = add({ kind: "input", title: "" }, offset);
      continue;
    }
    if (!t.startsWith("{")) {
      if (input) {
        input.title = input.title ? `${input.title}\n${line}` : line;
      } else if (t && !t.startsWith("---")) {
        // the daemon's own markers stay out of the steps; anything else is kept as is
        add({ kind: "raw", title: clip(t, 400) }, offset);
      }
      continue;
    }
    input = null;
    let o: Obj;
    try {
      o = obj(JSON.parse(t));
    } catch {
      add({ kind: "raw", title: clip(t, 400) }, offset);
      continue;
    }
    const type = str(o.type);
    const method = str(o.method);
    const params = obj(o.params);

    if (type === "assistant" || type === "user") {
      parseClaudeMessage(parser, o, type, offset);
    } else if (!parseCodexNotification(parser, method, params, offset) && method === "session/update") {
      parseAgyUpdate(parser, params, offset);
    }
  }
  // a reply that came only as whitespace chunks says nothing
  return steps.filter((s) => s.kind !== "text" || s.title.trim());
}
