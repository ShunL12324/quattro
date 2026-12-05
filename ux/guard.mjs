// PreToolUse guard for the ux-tester agent: a first-time user only has the app in a browser.
//   Bash: only `cd "<ux/.browser>" && playwright-cli -s=ux-... <command>` (no file:// pages)
//   Read: only what the browser session wrote (ux/.browser/.playwright-cli: screenshots, snapshots, console)
// Exit code 2 blocks the call and tells the agent why.
import path from "node:path";
import { fileURLToPath } from "node:url";

const BROWSER_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".browser",
);
const SHOTS = path.join(BROWSER_DIR, ".playwright-cli");

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
let parsed = {};
try {
  parsed = JSON.parse(raw || "{}");
} catch {
  process.stderr.write("blocked: unreadable tool call");
  process.exit(2); // fail closed
}
const { tool_name: tool, tool_input: input = {} } = parsed;

const deny = (why) => {
  process.stderr.write(
    `blocked: ${why}. As a first-time user you only have the app in your browser session.`,
  );
  process.exit(2);
};
const norm = (p) => path.resolve(p).toLowerCase();
// allowed calls are granted here, so the tester can run with --permission-mode dontAsk
const allow = () => {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    }),
  );
  process.exit(0);
};

if (tool === "Bash") {
  const cmd = String(input.command ?? "").trim();
  const m = cmd.match(
    /^cd\s+"([^"]+)"\s*&&\s*playwright-cli\s+-s=ux-[\w-]+\s+([\s\S]+)$/,
  );
  if (!m)
    deny(
      'run only: cd "<browser dir>" && playwright-cli -s=<your session> <command>',
    );
  if (norm(m[1]) !== norm(BROWSER_DIR)) deny("wrong working directory");
  if (/[;&|`]|\$\(/.test(m[2].replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "")))
    deny("one playwright-cli command at a time");
  if (
    /file:|view-source:|chrome:|localhost:(?!1430\b)\d+|127\.0\.0\.1/.test(m[2])
  )
    deny("stay on the app's page");
  if (/require\(|import\(|process\.|child_process|\bfs\b/.test(m[2]))
    deny("page scripts only");
  allow();
}
if (tool === "Read") {
  const p = norm(String(input.file_path ?? ""));
  if (
    !p.startsWith(SHOTS.toLowerCase() + path.sep) ||
    !/\.(png|jpe?g|yml|log)$/.test(p)
  )
    deny("you can only open your browser session's screenshots and snapshots");
  allow();
}
deny(`${tool} is not available`);
