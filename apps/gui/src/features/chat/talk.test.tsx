// @vitest-environment happy-dom
// Members among themselves (new look): one line, and all of it by who talks with whom on a click.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Message } from "../../lib/api";
import { Talk } from "./Talk";

vi.mock("../../design", async (load) => ({ ...(await load<object>()), Icon: () => null }));

const say = (id: number, sender: string, to: string, text: string) =>
  ({ id, sender, mentions: [to], text, kind: "chat", attachments: [], created_at: "2026-01-15T10:00:00Z" }) as never;
const items: Message[] = [
  say(1, "mei", "jun", "Which?"),
  say(2, "chen", "hao", "When?"),
  say(3, "jun", "mei", "The second"),
];

it("folds to who and the latest, stays open when drawn again, and shows each exchange", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n("en");
  const host = document.body.appendChild(document.createElement("div"));
  const show = async () => {
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <Talk
          groupId={1}
          items={items}
          names={new Set(["mei", "jun", "chen", "hao"])}
          forms={{}}
          hold={(_, change) => change()}
        >
          {(m) => <p key={m.id}>{m.text}</p>}
        </Talk>,
      ),
    );
    return root;
  };
  const root = await show();
  expect(host.querySelector(".rp-foldlabel")!.textContent).toMatch(/Mei.*Jun.*2/);
  expect(host.querySelector(".rp-foldsub")!.textContent).toContain("The second");
  expect(host.querySelector("p")).toBeNull();
  await act(async () => host.querySelector("button")!.click());
  expect([...host.querySelectorAll("section")].map((s) => s.querySelectorAll("p").length)).toEqual([2, 1]);
  act(() => root.unmount());
  const again = await show();
  expect(host.querySelectorAll("p")).toHaveLength(3);
  act(() => again.unmount());
  host.remove();
});
