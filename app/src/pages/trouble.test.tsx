// @vitest-environment happy-dom
import type { Sync } from "@quattro/contract";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import postFixture from "../../../contract/fixtures/post.json";
import { Connection } from "../connection.ts";
import { getText, RuntimeProvider, Store } from "../hooks.tsx";
import { failedWhy, stoppedWhy } from "./format.ts";
import { Post } from "./Post.tsx";
import { type Trouble, troubleOf, type Unusable, unusableWhy } from "./trouble.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// (as the engines and the core word them)
const SAID: [string, Trouble][] = [
  ["Workspace not trusted. Run claude in C:\\work\\q and accept the trust dialog", "trust"],
  ["API Error: Connection dropped (ECONNRESET). Check the proxy or firewall", "network"],
  ["API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)", "network"],
  ["API Error: The response stopped arriving. The response above may be incomplete.", "network"],
  ["stream disconnected before completion: error sending request for url (https://chatgpt.com/x)", "network"],
  ["Antigravity: failed to construct executor: unknown model key X: model not found", "model"],
  ["The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.", "model"],
  ["There's an issue with the selected model (x). It may not exist or you may not have access to it.", "model"],
  ['API Error: 500 {"error":"token refresh failed"}. This is a server-side issue, usually temporary', "service"],
  ["API Error: 529 Overloaded", "service"],
  ["Not logged in · Please run /login", "signIn"],
  ["Antigravity: Authentication required", "signIn"],
  ["Antigravity offers no models: is it signed in? (agy login)", "model"],
  ["API Error: 402 Add usage credits or subscribe", "pay"],
  ["Usage credits are required for this model.", "pay"],
  ["Request too large (max 32MB). Accumulated images and attachments pushed the request over the limit.", "tooLong"],
  ["Claude Code is not installed (no `claude` on PATH)", "notInstalled"],
  ["the piece's folder: git worktree add: fatal: connection x is already checked out", "folder"],
  ["running git (is it installed?): program not found", "folder"],
  ["the piece's folder: git worktree add: No space left on device", "disk"],
  ["Antigravity refused to go on", "refused"],
  ["the Claude Code session ended before it was done", "cut"],
  ["Antigravity did not answer within 60 seconds (initialize)", "cut"],
  ["Claude Code failed without saying why", "unknown"],
  ["spawn EPERM", "unknown"],
];

it("sorts what the engines say into what the boss can tell apart", () => {
  for (const [said, kind] of SAID) expect(troubleOf(said), said).toBe(kind);
});

it("says what happened and what to do in both languages, never in the engine's words", () => {
  const [zh, en] = [getText("zh"), getText("en")];
  for (const [said] of SAID) expect(stoppedWhy(said, zh.stop).line).not.toContain(said);
  expect(stoppedWhy("Not logged in · Please run /login", zh.stop).line).toBe(
    "已停下 · 引擎没登录，或者登录过期了。在这台电脑上重新登录，再点「继续」",
  );
  expect(stoppedWhy("spawn EPERM", en.stop).line).toBe(
    "Stopped · the engine failed in a way Quattro does not recognize. Press Resume to try again; if it stops again, look at the details",
  );
  expect(stoppedWhy("Codex is not installed", zh.stop).line).toContain("没找到 Codex");
  expect(stoppedWhy("You've hit your usage limit", zh.stop)).toEqual({ line: "已停下 · 额度已用完", quota: true });
  expect(failedWhy("Antigravity: Authentication required", zh.stop)).toBe("Antigravity 没登录，或者登录过期了");
});

it("says in the settings why an engine cannot be used", () => {
  const { unusable } = getText("zh").settings;
  const said: [string, Unusable][] = [
    ["codex is not installed", "notInstalled"],
    ["Antigravity is not installed (no `agy` on PATH)", "notInstalled"],
    ["Sign in with claude auth login", "signIn"],
    ["Sign in with codex login", "signIn"],
    ["Antigravity offers no models: is it signed in? (agy login)", "signIn"],
    ["Antigravity offers no models: dial tcp 1.2.3.4:443: i/o timeout", "network"],
    ["Timed out checking the engine", "unknown"],
    ["Engine exited before reporting its models", "unknown"],
    ["No models available", "unknown"],
  ];
  for (const [missing, kind] of said) expect(unusableWhy(missing, unusable), missing).toBe(unusable[kind]);
});

it("shows the engine's own words of a stopped post, and of a member that failed, on a click", async () => {
  const sync = structuredClone(postFixture) as unknown as Sync;
  const post = sync.rows.post.find((p) => p.n === 104)!;
  const [own, others] = ["API Error: Connection dropped (ECONNRESET).", "Codex: weird failure"];
  post.error = own;
  const session = { ...sync.rows.session[0], id: 900, post: post.id, work: null, state: "failed" as const };
  const [other] = sync.rows.member.filter((m) => m.id !== post.moderator);
  sync.rows.session = [
    { ...session, member: post.moderator, error: own },
    { ...session, id: 901, member: other.id, error: others },
  ];
  const store = new Store();
  store.applySync(sync);
  const connection = new Connection(store, {
    fetch: () => new Promise<Response>(() => {}),
    resolveTarget: () => new Promise(() => {}),
    storageKey: null,
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
        <Post projectId={1} postN={104} commentId={null} />
      </RuntimeProvider>,
    ),
  );
  const t = getText();
  const buttons = (label: string) => [...host.querySelectorAll("button")].filter((b) => b.textContent === label);
  const stopped = host.querySelector("#post-stopped")!;
  expect(stopped.textContent).toContain(stoppedWhy(own, t.stop).line);
  expect(host.textContent).not.toContain(own);
  expect(host.textContent).not.toContain(others);

  // (the moderator's are the post's own: they are shown once)
  expect(buttons(t.stop.own)).toHaveLength(2);
  for (const b of buttons(t.stop.own)) await act(async () => b.click());
  expect(stopped.nextElementSibling?.textContent).toBe(own);
  expect(host.querySelector("aside")?.textContent).toContain(others);

  for (const b of buttons(t.stop.ownClose)) await act(async () => b.click());
  expect(host.textContent).not.toContain(own);
  expect(host.textContent).not.toContain(others);
  await act(async () => root.unmount());
  host.remove();
});
