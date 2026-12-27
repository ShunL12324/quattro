// PreToolUse guard for the ux-tester agent: a first-time user only has the app in a browser.
//   Bash: only `cd "<ux/.browser/<session>>" && playwright-cli -s=<session> <command>` (no file:// pages)
//   Read: only what a browser session wrote (ux/.browser/<session>/.playwright-cli: screenshots, snapshots)
// Exit code 2 blocks the call and tells the agent why.
import path from "node:path";
import { fileURLToPath } from "node:url";

const BROWSER_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".browser",
);

const norm = (p) => path.resolve(p).toLowerCase();

/** Strips balanced `'...'` and `"..."` segments; returns null if a quote is left unclosed. */
function stripQuotes(s) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) return null;
      i = end + 1;
    } else if (ch === '"') {
      i++;
      let closed = false;
      while (i < s.length) {
        if (s[i] === "\\") {
          if (i + 1 >= s.length) return null;
          i += 2;
          continue;
        }
        if (s[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** Returns null when allowed, or a denial reason string. */
export function checkToolCall(parsed, browserDir = BROWSER_DIR) {
  const { tool_name: tool, tool_input: input = {} } = parsed ?? {};

  if (tool === "Bash") {
    const rawCmd = String(input.command ?? "");
    if (/[\r\n\0]/.test(rawCmd)) return "one playwright-cli command at a time";
    const cmd = rawCmd.trim();
    if (/[`$]/.test(cmd)) return "one playwright-cli command at a time";
    const m = cmd.match(
      /^cd\s+"([^"]+)"\s*&&\s*playwright-cli\s+-s=(ux-[\w-]+)\s+(.+)$/,
    );
    if (!m) {
      return 'run only: cd "<browser dir>" && playwright-cli -s=<your session> <command>';
    }
    // each tester works in its own session directory, named like the session
    if (
      m[1].endsWith("\\") ||
      norm(m[1]) !== norm(path.join(browserDir, m[2]))
    ) {
      return "wrong working directory";
    }
    const args = m[3];
    const outside = stripQuotes(args);
    if (outside === null || /[;&|<>(){}\\]/.test(outside)) {
      return "one playwright-cli command at a time";
    }
    if (
      /file:|view-source:|chrome:|localhost:(?!1430\b)\d+|127\.0\.0\.1/.test(
        args,
      )
    ) {
      return "stay on the app's page";
    }
    if (/require\(|import\(|process\.|child_process|\bfs\b/.test(args)) {
      return "page scripts only";
    }
    return null;
  }

  if (tool === "Read") {
    const p = norm(String(input.file_path ?? ""));
    // <browser>/<session>/.playwright-cli/<file>
    const rel = path.relative(norm(browserDir), p).split(path.sep);
    if (
      rel.length !== 3 ||
      !/^ux-[\w-]+$/.test(rel[0]) ||
      rel[1] !== ".playwright-cli" ||
      !/\.(png|jpe?g|yml|log)$/.test(p)
    ) {
      return "you can only open your browser session's screenshots and snapshots";
    }
    return null;
  }

  return `${tool} is not available`;
}

const isMain =
  Boolean(process.argv[1]) &&
  norm(process.argv[1]) === norm(fileURLToPath(import.meta.url));

if (isMain) {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let parsed = {};
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    process.stderr.write("blocked: unreadable tool call");
    process.exit(2); // fail closed
  }

  const why = checkToolCall(parsed);
  if (why !== null) {
    process.stderr.write(
      `blocked: ${why}. As a first-time user you only have the app in your browser session.`,
    );
    process.exit(2);
  }
  // allowed calls are granted here, so the tester can run with --permission-mode dontAsk
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    }),
  );
  process.exit(0);
}
