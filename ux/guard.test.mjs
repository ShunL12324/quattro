import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkToolCall } from "./guard.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const browserDir = path.join(here, ".browser");
const session = "ux-r01-t01";
const sessionDir = path.join(browserDir, session).replace(/\\/g, "/");
const run = (args) => `cd "${sessionDir}" && playwright-cli -s=${session} ${args}`;
const bash = (command) => checkToolCall({ tool_name: "Bash", tool_input: { command } }, browserDir);

test("allows plain playwright-cli commands, including quoted URLs and page scripts", () => {
  for (const args of [
    `open "http://localhost:1430/?daemon=47921&token=abc123"`,
    "snapshot",
    "click e12",
    'fill e12 "hello world"',
    "fill e12 'say \"hi\"'",
    'run-code "async (page) => { await page.click(\'.btn\'); for (let i = 0; i < 3; i++) { await page.waitForTimeout(50); } }"',
  ]) {
    assert.equal(bash(run(args)), null, args);
  }
});

test("rejects line breaks anywhere in the command", () => {
  for (const command of [
    `${run("snapshot")}\nwhoami`,
    `${run("snapshot")}\rwhoami`,
    `${run("snapshot")}\r\nid`,
    `${run('fill e12 "line1\nline2"')}`,
    `cd "${sessionDir}"\n&& playwright-cli -s=${session} snapshot`,
  ]) {
    assert.notEqual(bash(command), null, JSON.stringify(command));
  }
});

test("rejects $ and backticks anywhere, including inside quotes and cd path", () => {
  for (const command of [
    run('fill e12 "$(whoami)"'),
    run("fill e12 '$(whoami)'"),
    run('fill e12 "`whoami`"'),
    run("fill e12 '`whoami`'"),
    run('fill e12 "$HOME"'),
    run("fill e12 '$HOME'"),
    run("click $(id)"),
    run("click `id`"),
    `cd "${sessionDir}/$(whoami)/.." && playwright-cli -s=${session} snapshot`,
    `cd "${sessionDir}/\`whoami\`/.." && playwright-cli -s=${session} snapshot`,
  ]) {
    assert.notEqual(bash(command), null, command);
  }
});

test("rejects shell operators, redirections, subshells, escapes, and unclosed quotes outside quotes", () => {
  for (const args of [
    "snapshot; whoami",
    "snapshot && whoami",
    "snapshot || whoami",
    "snapshot & whoami",
    "snapshot | cat",
    "snapshot > out.txt",
    "snapshot < /etc/passwd",
    "click (e12)",
    "click {a,b}",
    'fill e12 "unclosed',
    "fill e12 'unclosed",
    'click \\" ; whoami "',
    "click \\' ; whoami '",
  ]) {
    assert.notEqual(bash(run(args)), null, args);
  }
  assert.notEqual(
    bash(`cd "${sessionDir}\\" && playwright-cli -s=${session} snapshot`),
    null,
    "trailing backslash escaping closing quote",
  );
});

test("keeps Read and other tool permissions unchanged", () => {
  const allowedRead = path.join(browserDir, session, ".playwright-cli", "shot.png");
  const outsideRead = path.join(here, "guard.mjs");
  assert.equal(checkToolCall({ tool_name: "Read", tool_input: { file_path: allowedRead } }, browserDir), null);
  assert.notEqual(checkToolCall({ tool_name: "Read", tool_input: { file_path: outsideRead } }, browserDir), null);
  assert.notEqual(checkToolCall({ tool_name: "Write", tool_input: { file_path: allowedRead } }, browserDir), null);
});

test("CLI exits 0 with allow JSON for valid calls and 2 for blocked calls", () => {
  const guardPath = path.join(here, "guard.mjs");
  const ok = spawnSync(process.execPath, [guardPath], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: run("snapshot") } }),
    encoding: "utf8",
  });
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).hookSpecificOutput.permissionDecision, "allow");

  const blocked = spawnSync(process.execPath, [guardPath], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command: `${run("snapshot")}\nwhoami` } }),
    encoding: "utf8",
  });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /^blocked:/);
});
