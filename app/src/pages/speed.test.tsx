// @vitest-environment happy-dom
// How long the home page takes with 500 solved posts. Fails when it becomes slow. (In a real browser, with layout
// and paint: `pnpm --filter @quattro/app layout --only home500`.)
import type { Found, Sync } from "@quattro/contract";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { many } from "../../../contract/fake.mjs";
import { Connection } from "../connection.ts";
import { RuntimeProvider, Store } from "../hooks.tsx";
import { _resetHomeSearchForTests, Home } from "./Home.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const none = { project: [], member: [], post: [], comment: [], work: [], question: [], session: [] };

async function run(all: Sync) {
  const took: Record<string, number> = {};
  const time = async (what: string, f: () => void) => {
    const start = performance.now();
    await act(async () => f());
    took[what] = performance.now() - start;
  };
  const store = new Store();
  const connection = new Connection(store, {
    resolveTarget: async () => ({ url: "", token: "" }),
    storageKey: null,
  });
  const hits: Found[] = all.rows.comment
    .slice(0, 50)
    .map((c) => ({ post: c.post, comment: c.id, by: "pip", text: c.body }));
  connection.find = async () => ({ hits, more: true, near: false });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const rows = () => host.querySelectorAll(".post-row").length;

  await time("open", () => {
    store.applySync({ ...all, rows: { ...all.rows, comment: [] } });
    root.render(
      <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
        <Home projectId={1} />
      </RuntimeProvider>,
    );
  });
  expect(rows()).toBeLessThan(40);
  await time("show all", () => {
    for (const more of host.querySelectorAll<HTMLElement>("section > .button")) more.click();
  });
  expect(rows()).toBe(all.rows.post.length);
  const post = { ...store.getPost(1200)!, fresh: 1 };
  await time("one post changed", () => store.applySync({ ...all, reset: false, rows: { ...none, post: [post] } }));
  await time("search", () => {
    const input = host.querySelector<HTMLInputElement>("input.search")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "测试");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelectorAll(".hit").length).toBe(50);

  await act(async () => root.unmount());
  host.remove();
  _resetHomeSearchForTests();
  return took;
}

it("opens, shows all, takes a change and searches quickly with 500 solved posts", async () => {
  const all = many();
  // The best of five: whatever else the computer does only adds time.
  const runs: Record<string, number>[] = [];
  for (let i = 0; i < 5; i++) runs.push(await run(all));
  const best = (what: string) => Math.min(...runs.map((r) => r[what]));
  const limits = { open: 300, "show all": 1500, "one post changed": 300, search: 400 };
  console.log(Object.keys(limits).map((what) => `${what}: ${best(what).toFixed(1)} ms`));
  for (const [what, limit] of Object.entries(limits)) expect(best(what), what).toBeLessThan(limit);
}, 60_000);
