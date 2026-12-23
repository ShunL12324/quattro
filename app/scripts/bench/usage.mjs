// Tokens, from Claude Code's transcripts, and what they come to.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Of all sessions whose folder is in this run's, and their subagents; each model response once. */
export function usage(id, all = path.join(os.homedir(), ".claude/projects")) {
  const files = fs.readdirSync(all).filter((d) => d.includes(id));
  const seen = new Map();
  const sessions = new Set();
  for (const d of files)
    for (const f of fs.readdirSync(path.join(all, d), { recursive: true })) {
      if (!f.endsWith(".jsonl")) continue;
      sessions.add(f);
      for (const line of fs.readFileSync(path.join(all, d, f), "utf8").split("\n")) {
        if (!line.includes('"usage"')) continue;
        const { type, message: m } = JSON.parse(line);
        if (type !== "assistant" || !m?.usage) continue;
        const u = seen.get(m.id)?.tokens ?? [0, 0, 0, 0, 0];
        const now = [
          m.usage.input_tokens,
          m.usage.cache_creation_input_tokens,
          m.usage.cache_creation?.ephemeral_5m_input_tokens,
          m.usage.cache_read_input_tokens,
          m.usage.output_tokens,
        ];
        seen.set(m.id, { model: m.model, tokens: now.map((n, i) => Math.max(n ?? 0, u[i])) });
      }
    }
  const sum = (i) => [...seen.values()].reduce((a, u) => a + u.tokens[i], 0);
  return {
    sessions: sessions.size,
    calls: seen.size,
    models: [...new Set([...seen.values()].map((u) => u.model))],
    fresh: sum(0),
    written: sum(1),
    written5m: sum(2),
    cached: sum(3),
    output: sum(4),
  };
}

/** In input tokens. `written5m` is the part of `written` that is cached for five minutes, not an hour. */
export function priced({ fresh, written, written5m, cached, output }) {
  return Math.round(fresh + 2 * (written - written5m) + 1.25 * written5m + 0.05 * cached + 5 * output);
}
