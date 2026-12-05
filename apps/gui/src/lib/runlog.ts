// Turns an engine's raw run log (Claude stream-json, Codex --json) into readable steps:
// commands with their output, files read or edited, messages, errors. Lines that are not
// recognised are kept as plain text, so nothing is hidden.
import { activityLabel } from "./format";

export interface RunStep {
  kind: "cmd" | "edit" | "read" | "say" | "text" | "error" | "done" | "raw";
  title: string;
  detail?: string;
  failed?: boolean;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "\n…" : s);
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));

/** Text of a tool result (a string, or a list of {type:"text"} parts). */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content.map((p) => (p && typeof p === "object" && "text" in p ? str(p.text) : "")).join("");
  return str(content);
}

export function readableRun(log: string): RunStep[] {
  const steps: RunStep[] = [];
  const pending = new Map<string, RunStep>(); // tool_use id -> its step, to attach the result
  for (const line of log.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (!t.startsWith("{")) {
      // the daemon writes the invocation line first; anything else non-JSON is kept as is
      if (!t.startsWith("---")) steps.push({ kind: "raw", title: clip(t, 400) });
      continue;
    }
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(t);
    } catch {
      steps.push({ kind: "raw", title: clip(t, 400) });
      continue;
    }
    const type = str(o.type);
    // ---- Claude Code (stream-json)
    if (type === "assistant" || type === "user") {
      const content = (o.message as { content?: unknown[] } | undefined)?.content ?? [];
      for (const part of content as Record<string, unknown>[]) {
        if (part.type === "text" && str(part.text).trim()) steps.push({ kind: "text", title: str(part.text).trim() });
        if (part.type === "tool_use") {
          const input = (part.input ?? {}) as Record<string, unknown>;
          const name = str(part.name);
          const arg = str(
            input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.description ?? "",
          );
          const label = activityLabel(`${name}: ${arg}`);
          const kind: RunStep["kind"] = /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)
            ? "edit"
            : name === "Read"
              ? "read"
              : /quattro say\b/.test(arg)
                ? "say"
                : "cmd";
          const step: RunStep = { kind, title: kind === "cmd" ? `${name}: ${clip(arg, 300)}` : label };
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
    if (type === "result") {
      const ok = o.subtype === "success" && !o.is_error;
      steps.push({
        kind: ok ? "done" : "error",
        title: ok ? "这一轮完成" : `这一轮失败：${str(o.result || o.subtype)}`,
      });
      continue;
    }
    // ---- Antigravity (event stream)
    if (o.event === "step_update") {
      const s = (o.step_update ?? {}) as Record<string, unknown>;
      if (s.state === "ACTIVE" && s.step_type === "tool") {
        const input = (s.input ?? s.args ?? {}) as Record<string, unknown>;
        const arg = Object.entries(input).find(
          ([k, v]) => typeof v === "string" && /command|path|file|pattern|query|url/i.test(k),
        )?.[1];
        const name = str(s.tool_name ?? s.name ?? "tool");
        const label = activityLabel(`${name}: ${str(arg ?? "")}`);
        steps.push({
          kind: label.startsWith("改") ? "edit" : label.startsWith("读") ? "read" : "cmd",
          title: label.startsWith("运行") ? `${name}: ${clip(str(arg ?? ""), 300)}` : label,
        });
      }
      continue;
    }
    if (o.event === "result") {
      const r = (o.result ?? {}) as Record<string, unknown>;
      const ok = r.status === "SUCCESS";
      steps.push({ kind: ok ? "done" : "error", title: ok ? "这一轮完成" : `这一轮失败：${str(r.error ?? r.status)}` });
      continue;
    }
    // ---- Codex (--json)
    if (type === "item.completed") {
      const item = (o.item ?? {}) as Record<string, unknown>;
      const it = str(item.type);
      if (it === "command_execution") {
        const code = item.exit_code as number | undefined;
        steps.push({
          kind: "cmd",
          title: str(item.command),
          detail: clip(str(item.aggregated_output).trim(), 2000) || undefined,
          failed: typeof code === "number" && code !== 0,
        });
      } else if (it === "file_change") {
        for (const c of (item.changes as Record<string, unknown>[] | undefined) ?? [])
          steps.push({
            kind: "edit",
            title: `${str(c.kind) === "add" ? "新建" : str(c.kind) === "delete" ? "删除" : "改"} ${str(c.path)}`,
          });
      } else if (it === "agent_message" && str(item.text).trim()) {
        steps.push({ kind: "text", title: str(item.text).trim() });
      }
      continue;
    }
    if (type === "turn.completed") steps.push({ kind: "done", title: "这一轮完成" });
    if (type === "turn.failed" || type === "error")
      steps.push({
        kind: "error",
        title: `这一轮失败：${str((o.error as { message?: string } | undefined)?.message ?? o.message ?? "")}`,
      });
  }
  return steps;
}
